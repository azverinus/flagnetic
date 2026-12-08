package identity

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/netip"
	"net/url"
	"slices"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/domain/identity"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// FailureCode is why a sign-in did not end with a session, as the sign-in
// page is told.
type FailureCode string

// The codes the sign-in page is redirected with.
const (
	// CodeSSOFailed: the sign-in could not be verified (protocol, signature,
	// state, an attempt gone) or the instance could not carry it out.
	CodeSSOFailed FailureCode = "sso_failed"
	// CodeIDPError: the identity provider refused the sign-in itself, or let the
	// person in and did not say what its preset must know of them.
	CodeIDPError FailureCode = "idp_error"
	// CodeMemberNotFound: no member matches the person, and their address is
	// not what refuses them.
	CodeMemberNotFound FailureCode = "member_not_found"
	// CodeMemberDeactivated: the member was deactivated.
	CodeMemberDeactivated FailureCode = "member_deactivated"
	// CodeAttemptMismatch: the browser completing the sign-in is not the one
	// that started it, or the person re-authenticating is not the member
	// signed in.
	CodeAttemptMismatch FailureCode = "attempt_mismatch"
	// CodeIdentityLinked: linking an identity found its subject linked to
	// another member.
	CodeIdentityLinked FailureCode = "identity_linked"
	// CodeSSORequired: the person's email domain is enforced to another
	// provider, which the failure names.
	CodeSSORequired FailureCode = "sso_required"
	// CodeEmailNotAllowed: the person's address, which the failure names, is
	// outside the provider's domains, or their Google account is of no Workspace
	// of those domains, and they are linked to no member.
	CodeEmailNotAllowed FailureCode = "email_not_allowed"
	// CodeGroupNotAllowed: the provider, which the failure names, requires
	// groups and the person claims none of them.
	CodeGroupNotAllowed FailureCode = "group_not_allowed"
)

// SignInFailure ends a sign-in with a code for the sign-in page.
type SignInFailure struct {
	Code  FailureCode
	Cause error
	// Kind is the protocol of the provider the sign-in was through, empty
	// when it failed before the provider was known.
	Kind identity.Kind
	// Intent is what the attempt was for, empty when it failed before the
	// attempt was known. The browser of a link or a re-authentication lands
	// on the settings of the member signed in; one that signs in lands on the
	// sign-in page.
	Intent identity.Intent
	// TestPage is where the browser of a test sign-in lands, to read there why
	// it failed; empty for any other intent.
	TestPage string
	// Provider is the slug of the provider to sign in through instead, for
	// CodeSSORequired, or of the one that refused, for CodeGroupNotAllowed.
	Provider string
	// Email is the address the person used, for CodeEmailNotAllowed: somebody
	// with several accounts at the provider sees which one was refused.
	Email string
}

func (f *SignInFailure) Error() string {
	if f.Cause == nil {
		return string(f.Code)
	}
	return string(f.Code) + ": " + f.Cause.Error()
}

func (f *SignInFailure) Unwrap() error { return f.Cause }

func fail(code FailureCode, cause error) error { return &SignInFailure{Code: code, Cause: cause} }

// RequireSSO refuses a sign-in, link or re-authentication of an email whose
// domain is enforced to another provider, naming that one.
func RequireSSO(provider string) error {
	return &SignInFailure{Code: CodeSSORequired, Provider: provider,
		Cause: errors.New("the email's domain is enforced to the auth provider " + provider)}
}

// refuseEnforced returns RequireSSO when email's domain is enforced to a
// provider other than p; nil otherwise.
func refuseEnforced(ctx context.Context, members Members, p identity.Provider, email string) error {
	enforced, err := members.EnforcedProvider(ctx, email)
	if err != nil || enforced == "" || enforced == p.Slug {
		return err
	}
	return RequireSSO(enforced)
}

// refuseOutsideGroups refuses group_not_allowed, naming p, the person claims
// describe when p requires groups and they claim none of them; nil otherwise.
func refuseOutsideGroups(p identity.Provider, claims identity.VerifiedClaims) error {
	if err := p.CheckRequiredGroups(claims); err != nil {
		return &SignInFailure{Code: CodeGroupNotAllowed, Provider: p.Slug, Cause: err}
	}
	return nil
}

// inKind names kind as the protocol of the sign-in err ends, if err is a
// failure that does not say yet.
func inKind(kind identity.Kind, err error) error {
	var f *SignInFailure
	if errors.As(err, &f) && f.Kind == "" {
		f.Kind = kind
	}
	return err
}

// inIntent names the intent of the attempt as that of the sign-in err ends, if
// err is a failure that does not say yet.
func inIntent(intent identity.Intent, err error) error {
	var f *SignInFailure
	if errors.As(err, &f) && f.Intent == "" {
		f.Intent = intent
	}
	return err
}

// AttemptStore keeps sign-in attempts.
type AttemptStore interface {
	// CreateAttempt stores a, and deletes the attempts that expired before
	// now, so abandoned ones do not pile up.
	CreateAttempt(ctx context.Context, a identity.Attempt, now time.Time) error
	// TakeCallback marks the live attempt with the state's hash as answered
	// at now and returns it, in one step; ErrNotFound when there is none, it
	// was answered already or it expired, or its intent is none of intents
	// when any is named, and it is then left as it was.
	TakeCallback(ctx context.Context, state identity.SecretHash, now time.Time, intents ...identity.Intent) (identity.Attempt, error)
	// StoreClaims stores the verified claims on the attempt and the hash of
	// the token its browser completes with.
	StoreClaims(ctx context.Context, attempt identity.AttemptID, completion identity.SecretHash, c identity.VerifiedClaims) error
	DeleteAttempt(ctx context.Context, attempt identity.AttemptID) error
	// TakeCompletion deletes the attempt completing with the token's hash and
	// returns it, claims included; ErrNotFound when there is none.
	TakeCompletion(ctx context.Context, completion identity.SecretHash) (identity.Attempt, error)
}

// LinkStore keeps identities.
type LinkStore interface {
	// IdentityBySubject returns the identity linking subject at provider,
	// locked until the unit of work ends; ErrNotFound when there is none.
	IdentityBySubject(ctx context.Context, provider identity.ProviderID, subject string) (identity.Identity, error)
	// CreateIdentity stores i; ErrIdentityLinked when its subject is linked at
	// its provider already.
	CreateIdentity(ctx context.Context, i identity.Identity) error
	// RecordIdentitySignIn stores that the identity signed in at at.
	RecordIdentitySignIn(ctx context.Context, i identity.ID, at time.Time) error
	// MemberIdentities returns the identities member holds, oldest first, each
	// with the provider it is at.
	MemberIdentities(ctx context.Context, member identity.MemberID) ([]LinkedIdentity, error)
	// DeleteIdentity deletes the identity.
	DeleteIdentity(ctx context.Context, i identity.ID) error
}

// MemberRecord is a member as the identity context sees them.
type MemberRecord struct {
	identity.KnownMember
	Email       string
	DisplayName string
	// Provider is the slug of the auth provider whose SCIM token provisioned
	// the member, "" for one it did not.
	Provider string
	// CreatorSetPassword is whether whoever created the member set their
	// password, and neither the member nor an auth provider has ended that
	// since.
	CreatorSetPassword bool
}

// Members is what the identity context asks of the access context, acting in
// the unit of work the context it is given carries.
type Members interface {
	// MemberByEmail returns the member holding email whatever its case; false
	// when none does.
	MemberByEmail(ctx context.Context, email string) (MemberRecord, bool, error)
	// MemberByID returns the member; false when none has the identifier.
	MemberByID(ctx context.Context, member identity.MemberID) (MemberRecord, bool, error)
	// MemberByExternalID returns the member the provider with this slug
	// provisioned with externalID as their external ID; false when none.
	MemberByExternalID(ctx context.Context, provider, externalID string) (MemberRecord, bool, error)
	// ProvisionMember creates an active member without a password and records
	// that provider provisioned them.
	ProvisionMember(ctx context.Context, email, displayName string, kind identity.Kind, provider, requestID string) (MemberRecord, error)
	// PreviewMember returns the member ProvisionMember would create, creating
	// nobody; its error when it would refuse them.
	PreviewMember(ctx context.Context, email, displayName string) (MemberRecord, error)
	// ActivateInvited makes the invited member active through provider, as
	// accepting their invitation would, redeeming it and the grant it carries
	// while it is open; identity.ErrMemberNotFound when they are no longer
	// invited.
	ActivateInvited(ctx context.Context, member identity.MemberID, kind identity.Kind, provider, requestID string) (MemberRecord, error)
	// HoldAuthSettings holds the auth settings against a change until the
	// unit of work ends. A sign-in takes it before any other lock: a change
	// of the settings or of a provider locks the settings first and the
	// provider after, so a sign-in that held the provider's row first (by
	// locking it, or by linking an identity that refers to it) and the
	// settings only when it opens its session would wait on that change
	// while the change waits on it. It returns the experimental features that
	// are on, as stored: a replica that has not heard of a switch yet judges
	// by it all the same.
	HoldAuthSettings(ctx context.Context) (identity.FeaturesOn, error)
	// OpenSession opens a session of member signed in through provider and
	// returns the value of its cookie.
	OpenSession(ctx context.Context, s SessionRequest) (secret.String, error)
	// Reauthenticate records that the member, whom the caller holds locked,
	// proved through the provider who they are, in their session; RequireSSO
	// when their email's domain is enforced to another provider.
	Reauthenticate(ctx context.Context, r Reauthentication) error
	// EndCreatorAccess removes the password the creator of member set, with
	// every session, personal access token, passkey and identity of theirs but
	// keep, zero for none, and records what ended. The caller holds the
	// providers of the member's identities and the instance admins.
	EndCreatorAccess(ctx context.Context, member identity.MemberID, keep identity.ID, provider, requestID string) error
	// RevokeProviderSessions ends every session of member opened through the
	// provider with this slug, and returns how many it ended.
	RevokeProviderSessions(ctx context.Context, member identity.MemberID, provider string) (int, error)
	// RecordFailedSignIn records that member could not sign in through
	// provider, and why.
	RecordFailedSignIn(ctx context.Context, member MemberRecord, kind identity.Kind, provider, reason, requestID string) error
	// LockMember returns the member, locked until the unit of work ends, so
	// the changes to their ways in are made one at a time; false when none has
	// the identifier.
	LockMember(ctx context.Context, member identity.MemberID) (MemberRecord, bool, error)
	// LockInstanceAdmins serializes, until the unit of work ends, every
	// change that could leave the instance without an active instance admin.
	// A unit of work that may change a member's access takes it before the
	// member's lock, the order every change of access takes, so two of them
	// never wait on each other.
	LockInstanceAdmins(ctx context.Context) error
	// PasswordSetAt returns when the member set the password they hold, nil
	// when they hold none.
	PasswordSetAt(ctx context.Context, member identity.MemberID) (*time.Time, error)
	// EnforcedProvider returns the slug of the auth provider email's domain
	// is enforced to; "" when it is not.
	EnforcedProvider(ctx context.Context, email string) (string, error)
	// EnsureWayIn refuses, with the conflict last_auth_method, unlinking the
	// identity without ("" for none) when no other usable way in would remain
	// to member, whom the caller holds locked.
	EnsureWayIn(ctx context.Context, member MemberRecord, without identity.ID) error
}

// SessionResolver tells who a session cookie signs in.
type SessionResolver interface {
	// SessionOf returns the member and the session the cookie signs in; false
	// when it signs nobody in.
	SessionOf(ctx context.Context, cookie string) (identity.MemberID, identity.SessionID, bool, error)
}

// LinkedIdentity is an identity with the provider it is at.
type LinkedIdentity struct {
	identity.Identity
	ProviderSlug string
	ProviderName string
	Kind         identity.Kind
	Preset       identity.Preset
	// ProviderEnabled is whether the provider is enabled, which does not yet
	// say that the identity signs anybody in: Works does.
	ProviderEnabled bool
}

// Works reports whether the identity's provider signs people in with the
// features on on.
func (i LinkedIdentity) Works(on identity.FeaturesOn) bool {
	return identity.Provider{Kind: i.Kind, Preset: i.Preset, Enabled: i.ProviderEnabled}.Works(on)
}

// ErrIdentityLinked refuses linking a subject that is linked to a member at
// its provider already.
var ErrIdentityLinked = errors.New("identity: the subject is already linked")

// SessionRequest asks for the session of a member who signed in.
type SessionRequest struct {
	Member MemberRecord
	// Kind is the protocol of the provider, Provider its slug.
	Kind      identity.Kind
	Provider  string
	ClientIP  netip.Addr
	UserAgent string
	RequestID string
}

// OIDCConfig is what the instance presents to an OIDC provider as a client.
type OIDCConfig struct {
	Issuer       string
	ClientID     string
	ClientSecret secret.String
	RedirectURL  string
	Scopes       []string
	Claims       identity.Claims
	// Prompt, when not empty, asks the provider to authenticate the person
	// anew, whatever session they hold there.
	Prompt string
}

// OIDCClient speaks the OpenID Connect authorization code flow with PKCE.
type OIDCClient interface {
	// AuthorizationURL returns where a browser is sent to authenticate, for
	// an attempt with this state, nonce and code verifier.
	AuthorizationURL(ctx context.Context, cfg OIDCConfig, state, nonce, codeVerifier string) (string, error)
	// Exchange trades code for tokens and verifies the ID token: signature,
	// issuer, audience, expiry and nonce. It reads the claims cfg names,
	// asking the provider's UserInfo for the email when the token holds none.
	Exchange(ctx context.Context, cfg OIDCConfig, code, codeVerifier, nonce string) (identity.VerifiedClaims, error)
}

// Opener opens a value sealed under the instance's secret key.
type Opener interface {
	Open(purpose secret.Purpose, sealed string, binding secret.Binding) ([]byte, error)
}

// SignInDeps are what the sign-in use cases run on.
type SignInDeps struct {
	Tx         Transactor
	Providers  ProviderStore
	Features   Features
	Attempts   AttemptStore
	Identities LinkStore
	Members    Members
	// Sessions tells who the session a link or a re-authentication is made in
	// belongs to.
	Sessions SessionResolver
	// Mappings and Access give a member what the provider's group mappings
	// map the groups they claim to.
	Mappings MappingStore
	Access   ProviderAccess
	// SCIMGroups and Tests are for a test sign-in: the first to judge the
	// groups a member would be in, the second to keep its result.
	SCIMGroups MemberGroups
	Tests      TestSignInStore
	Logger     *slog.Logger
	OIDC       OIDCClient
	SAML       SAMLClient
	OAuth2     OAuth2Client
	Replays    ReplayStore
	Opener     Opener
	Audit      AuditLog
	Clock      clock.Clock
	IDs        *id.Source
	Random     io.Reader
	// BaseURL is the instance's public origin, nil when not configured.
	BaseURL *url.URL
}

func (d SignInDeps) now() time.Time { return d.Clock.Now().UTC().Truncate(time.Microsecond) }

// enabledProvider returns the enabled provider with slug and one of kinds,
// every kind when none is named; a disabled one, one whose experimental feature
// is off, or one of another kind, is not found, so its endpoints answer as
// unknown ones do.
func (d SignInDeps) enabledProvider(ctx context.Context, slug string, kinds ...identity.Kind) (identity.Provider, error) {
	p, err := providerOf(ctx, d.Providers, slug)
	if err != nil {
		return p, err
	}
	on, err := d.Features.FeaturesOn(ctx)
	if err != nil {
		return p, err
	}
	if !p.Works(on) || (len(kinds) > 0 && !slices.Contains(kinds, p.Kind)) {
		return p, errProviderNotFound
	}
	return p, nil
}

func (d SignInDeps) oidcConfig(p identity.Provider) (OIDCConfig, error) {
	if d.BaseURL == nil {
		return OIDCConfig{}, errors.New("the instance has no public URL")
	}
	plain, err := d.Opener.Open(secret.PurposeOIDCClientSecret, p.OIDC.SealedClientSecret, providerSecretBinding(p.ID))
	if err != nil {
		return OIDCConfig{}, fmt.Errorf("opening the client secret of %s: %w", p.Slug, err)
	}
	return OIDCConfig{
		Issuer: p.OIDC.Issuer, ClientID: p.OIDC.ClientID, ClientSecret: secret.New(string(plain)),
		RedirectURL: identity.RedirectURI(d.BaseURL, p.Slug), Scopes: p.OIDC.Scopes, Claims: p.OIDC.Claims,
	}, nil
}

// StartSignIn begins a sign-in through an auth provider.
type StartSignIn struct{ d SignInDeps }

// NewStartSignIn returns the handler.
func NewStartSignIn(d SignInDeps) *StartSignIn { return &StartSignIn{d: d} }

// StartCommand asks to sign in through the provider Slug and return to
// ReturnTo afterwards, or, with Intent identity.IntentReauthenticate, to prove
// again who the member signed in is. Any other Intent signs in: a link starts
// with StartLink.
type StartCommand struct {
	Slug     string
	ReturnTo string
	Intent   identity.Intent
	// SessionCookie is the value of the session cookie the browser sent, ""
	// for none: a re-authentication starts only in a live session.
	SessionCookie string
}

// Started is where the browser goes, and the cookie that binds the attempt to
// it.
type Started struct {
	RedirectURL string
	// Cookie is the value of the cookie to set; the attempt keeps only its
	// hash.
	Cookie secret.String
	// Lifetime is how long the cookie lives.
	Lifetime time.Duration
}

// Handle creates an attempt bound to a new cookie and answers the provider's
// authorization address. A disabled or unknown provider is not found; one the
// instance cannot reach is SignInFailure sso_failed, and a re-authentication
// without a live session attempt_mismatch.
func (h *StartSignIn) Handle(ctx context.Context, cmd StartCommand) (Started, error) {
	if cmd.Intent == identity.IntentReauthenticate {
		return h.startReauthentication(ctx, cmd)
	}
	return h.start(ctx, cmd.Slug, cmd.ReturnTo, nil)
}

// binding is what an attempt made while signed in is for, a link, a
// re-authentication or a test, and the member and session it is bound to.
type binding struct {
	intent  identity.Intent
	member  identity.MemberID
	session identity.SessionID
}

// attempt returns the bound attempt; requestID is the AuthnRequest's of a SAML
// provider, empty for OIDC. A test returns to the provider's page, whatever
// returnTo is.
func (b *binding) attempt(attemptID identity.AttemptID, p identity.Provider, returnTo, requestID string,
	s identity.Secrets, now time.Time,
) identity.Attempt {
	switch b.intent {
	case identity.IntentTest:
		return identity.NewTestAttempt(attemptID, p, b.member, b.session, requestID, s, now)
	case identity.IntentReauthenticate:
		return identity.NewReauthenticationAttempt(attemptID, p.ID, b.member, b.session, returnTo, requestID, s, now)
	}
	return identity.NewLinkAttempt(attemptID, p.ID, b.member, b.session, returnTo, requestID, s, now)
}

// reauthenticates reports whether the provider must authenticate the person
// anew; a nil binding, a sign-in, does not ask for it.
func (b *binding) reauthenticates() bool {
	return b != nil && b.intent == identity.IntentReauthenticate
}

// start creates the attempt of a sign-in, or the one bound describes when it
// is not nil, and answers where the browser goes.
func (h *StartSignIn) start(ctx context.Context, slug, returnTo string, bound *binding) (Started, error) {
	p, err := h.d.enabledProvider(ctx, slug)
	if err != nil {
		return Started{}, err
	}
	return h.startAt(ctx, p, returnTo, bound)
}

// startAt is start at the provider p, whether it signs people in or not.
func (h *StartSignIn) startAt(ctx context.Context, p identity.Provider, returnTo string, bound *binding) (started Started, err error) {
	defer func() { err = inKind(p.Kind, err) }()
	if p.Kind == identity.KindSAML {
		return h.startSAML(ctx, p, returnTo, bound)
	}
	now := h.d.now()
	secrets := identity.NewSecrets(h.d.Random)
	attemptID := id.New[identity.Attempt](h.d.IDs)
	attempt := identity.NewLoginAttempt(attemptID, p.ID, returnTo, secrets, now)
	if bound != nil {
		attempt = bound.attempt(attemptID, p, returnTo, "", secrets, now)
	}
	redirect, err := h.d.authorizationURL(ctx, p, attempt, secrets.State)
	if err != nil {
		return Started{}, fail(CodeSSOFailed, err)
	}
	err = h.d.Tx.Within(ctx, func(ctx context.Context) error { return h.d.Attempts.CreateAttempt(ctx, attempt, now) })
	if err != nil {
		return Started{}, err
	}
	return Started{RedirectURL: redirect, Cookie: secret.New(secrets.Cookie), Lifetime: identity.AttemptLifetime}, nil
}

// authorizationURL returns where p, an OIDC or OAuth2 provider, is asked to
// authenticate the person of attempt, anew for a re-authentication.
func (d SignInDeps) authorizationURL(ctx context.Context, p identity.Provider, attempt identity.Attempt, state string) (string, error) {
	fresh := attempt.Intent == identity.IntentReauthenticate
	if p.OAuth2 != nil {
		cfg, err := d.oauth2Config(p)
		if err != nil {
			return "", err
		}
		if fresh {
			cfg.AuthorizationParams = p.FreshSignInParams()
		}
		return d.OAuth2.AuthorizationURL(cfg, state, attempt.CodeVerifier), nil
	}
	cfg, err := d.oidcConfig(p)
	if err != nil {
		return "", err
	}
	if fresh {
		cfg.Prompt = identity.FreshSignInPrompt(cfg.Issuer)
	}
	return d.OIDC.AuthorizationURL(ctx, cfg, state, attempt.Nonce, attempt.CodeVerifier)
}

// exchange trades the code p answered attempt with for who signed in.
func (d SignInDeps) exchange(ctx context.Context, p identity.Provider, attempt identity.Attempt, code string) (identity.VerifiedClaims, error) {
	if code == "" {
		return identity.VerifiedClaims{}, errors.New("the callback carries no code")
	}
	if p.OAuth2 != nil {
		cfg, err := d.oauth2Config(p)
		if err != nil {
			return identity.VerifiedClaims{}, err
		}
		claims, addresses, err := d.OAuth2.Exchange(ctx, cfg, code, attempt.CodeVerifier)
		if err != nil {
			return identity.VerifiedClaims{}, err
		}
		return p.WithAddress(claims, addresses), nil
	}
	cfg, err := d.oidcConfig(p)
	if err != nil {
		return identity.VerifiedClaims{}, err
	}
	return d.OIDC.Exchange(ctx, cfg, code, attempt.CodeVerifier, attempt.Nonce)
}

// takeAnswered returns the provider with slug, which is of one of kinds, and
// the attempt its answer names by state, taken once. A provider that signs
// nobody in is not found, so its endpoints answer as unknown ones do, unless
// the attempt is a test, and no other attempt is taken there. A test whose
// provider's experimental feature was switched off since it started ends
// sso_failed, as a state that names no live attempt does, or one that belongs
// to another provider.
func (d SignInDeps) takeAnswered(ctx context.Context, slug, state string, kinds ...identity.Kind) (identity.Provider, identity.Attempt, error) {
	var none identity.Attempt
	p, err := providerOf(ctx, d.Providers, slug)
	if err != nil {
		return p, none, err
	}
	if !slices.Contains(kinds, p.Kind) {
		return p, none, errProviderNotFound
	}
	on, err := d.Features.FeaturesOn(ctx)
	if err != nil {
		return p, none, err
	}
	var intents []identity.Intent
	if !p.Works(on) {
		intents = []identity.Intent{identity.IntentTest}
	}
	attempt, err := d.Attempts.TakeCallback(ctx, identity.HashSecret(state), d.now(), intents...)
	switch {
	case errors.Is(err, ErrNotFound) && !p.Works(on):
		return p, none, errProviderNotFound
	case errors.Is(err, ErrNotFound):
		return p, none, fail(CodeSSOFailed, errors.New("the state names no live attempt"))
	case err != nil:
		return p, none, err
	case attempt.Provider != p.ID:
		return p, none, d.end(ctx, attempt, fail(CodeSSOFailed, errors.New("the state belongs to another provider")))
	case !p.Takes(attempt.Intent, on):
		return p, none, d.end(ctx, attempt, fail(CodeSSOFailed, errFeatureSwitchedOff))
	}
	return p, attempt, nil
}

// errFeatureSwitchedOff ends a test sign-in overtaken by the switch of its
// provider's experimental feature.
var errFeatureSwitchedOff = errors.New("the provider's experimental feature was switched off meanwhile")

// end deletes an attempt that cannot go on, and returns why; a test keeps it
// as its result.
func (d SignInDeps) end(ctx context.Context, a identity.Attempt, why error) error {
	ctx = context.WithoutCancel(ctx)
	return errors.Join(d.failTest(ctx, a, inIntent(a.Intent, why)), d.Attempts.DeleteAttempt(ctx, a.ID))
}

// CompleteCallback takes the answer of an OIDC or OAuth2 identity provider.
type CompleteCallback struct{ d SignInDeps }

// NewCompleteCallback returns the handler.
func NewCompleteCallback(d SignInDeps) *CompleteCallback { return &CompleteCallback{d: d} }

// CallbackCommand is what the identity provider's redirect to the callback
// carried.
type CallbackCommand struct {
	Slug  string
	State string
	Code  string
	// IDPError is the provider's error parameter, when it refused the sign-in.
	IDPError string
}

// Handle verifies the provider's answer and stores the person's claims on
// the attempt, changing nothing about any member, and returns the token the
// browser completes the sign-in with. The attempt is answered once: a state
// seen again, unknown or expired is SignInFailure sso_failed, and an answer
// that does not verify ends the attempt.
func (h *CompleteCallback) Handle(ctx context.Context, cmd CallbackCommand) (token string, err error) {
	p, attempt, err := h.d.takeAnswered(ctx, cmd.Slug, cmd.State, identity.KindOIDC, identity.KindOAuth2)
	defer func() { err = inKind(p.Kind, err) }()
	if err != nil {
		return "", err
	}
	if cmd.IDPError != "" {
		return "", h.d.end(ctx, attempt, fail(CodeIDPError, errors.New("the identity provider answered "+clip(cmd.IDPError, 100))))
	}
	claims, err := h.d.exchange(ctx, p, attempt, cmd.Code)
	if errors.Is(err, ErrIDPFailed) {
		return "", h.d.end(ctx, attempt, fail(CodeIDPError, err))
	}
	if err != nil {
		return "", h.d.end(ctx, attempt, fail(CodeSSOFailed, err))
	}
	if err = attempt.CheckAuthentication(claims); err != nil {
		return "", h.d.end(ctx, attempt, fail(CodeSSOFailed, err))
	}
	token = identity.NewToken(h.d.Random)
	if err = h.d.Attempts.StoreClaims(ctx, attempt.ID, identity.HashSecret(token), claims); err != nil {
		return "", h.d.end(ctx, attempt, err)
	}
	return token, nil
}

// CompleteSignIn completes a sign-in in the browser that started it.
type CompleteSignIn struct{ d SignInDeps }

// NewCompleteSignIn returns the handler.
func NewCompleteSignIn(d SignInDeps) *CompleteSignIn { return &CompleteSignIn{d: d} }

// CompleteCommand completes the sign-in the token names, presenting the
// browser's attempt cookie.
type CompleteCommand struct {
	Token string
	// Cookie is the value of the attempt cookie the browser sent, "" for none.
	Cookie string
	// SessionCookie is the value of the session cookie the browser sent, ""
	// for none: a link or a re-authentication completes only in the session
	// that started it.
	SessionCookie string
	ClientIP      netip.Addr
	UserAgent     string
	RequestID     string
}

// SignedIn is the session a sign-in opened and where its browser goes next.
type SignedIn struct {
	// Cookie is the value of the session cookie.
	Cookie   secret.String
	ReturnTo string
	// Kind is the protocol of the provider the member signed in through.
	Kind identity.Kind
	// Linked is true when the attempt linked an identity to the member signed
	// in already, who needs no session: Cookie is then empty.
	Linked bool
	// Reauthenticated is true when the attempt had the member signed in prove
	// again who they are, in the session they hold: Cookie is then empty.
	Reauthenticated bool
	// Tested is true when the attempt was a test, which changed nothing: Cookie
	// is then empty, and ReturnTo is where its result is read.
	Tested bool
}

// unresolved refuses a person no rule lets in; completion turns it into a
// failure code once its unit of work has rolled back.
type unresolved struct {
	err error
	// email is the address the person claimed.
	email  string
	member MemberRecord
	// known is whether the person is that member: linked to them, or holding their
	// email where the provider vouches for it. A member merely named by an
	// email the provider does not vouch for is not known, so nobody can fill a
	// member's audit trail with refusals by claiming their address.
	known bool
}

// reasonNotLinked is why an active member could not sign in: the subject is
// not linked to them and the provider does not link by email.
const reasonNotLinked = "not_linked"

// reasonGroupNotAllowed is why a member the provider would otherwise let in
// could not sign in: they claim none of its required groups.
const reasonGroupNotAllowed = "group_not_allowed"

func (u *unresolved) Error() string { return u.err.Error() }
func (u *unresolved) Unwrap() error { return u.err }

// Handle deletes the attempt, so it completes once, and checks the
// browser's cookie against the one the attempt was bound to, in constant
// time: another browser changes nothing. Then, in one transaction, it
// resolves the verified person to a member, provisions or links as the
// provider allows, and opens the session. A person who matches no member who
// may sign in is SignInFailure member_not_found or member_deactivated, or
// email_not_allowed, naming their address, when it or their Google account is
// outside the provider's domains; one
// whose email's domain is enforced to another provider is sso_required,
// naming it; one in none of the groups the provider requires is
// group_not_allowed, whoever they are, linked already or not.
func (h *CompleteSignIn) Handle(ctx context.Context, cmd CompleteCommand) (signed SignedIn, err error) {
	now := h.d.now()
	attempt, err := h.d.Attempts.TakeCompletion(ctx, identity.HashSecret(cmd.Token))
	if errors.Is(err, ErrNotFound) {
		return SignedIn{}, fail(CodeSSOFailed, errors.New("the completion names no attempt"))
	}
	if err != nil {
		return SignedIn{}, err
	}
	defer func() { err = h.d.failTest(context.WithoutCancel(ctx), attempt, inIntent(attempt.Intent, err)) }()
	if !attempt.Live(now) || attempt.Claims == nil {
		return SignedIn{}, fail(CodeSSOFailed, errors.New("the attempt expired"))
	}
	if cmd.Cookie == "" || !identity.HashSecret(cmd.Cookie).Equal(attempt.CookieHash) {
		return SignedIn{}, fail(CodeAttemptMismatch, errors.New("the browser did not start the attempt"))
	}
	on, err := h.d.Features.FeaturesOn(ctx)
	if err != nil {
		return SignedIn{}, err
	}
	p, err := h.d.Providers.ProviderByID(ctx, attempt.Provider)
	if errors.Is(err, ErrNotFound) || (err == nil && !p.Takes(attempt.Intent, on)) {
		return SignedIn{}, fail(CodeSSOFailed, errors.New("the provider is gone or disabled, or its experimental feature is off"))
	}
	if err != nil {
		return SignedIn{}, err
	}
	defer func() { err = inKind(p.Kind, err) }()
	switch attempt.Intent {
	case identity.IntentLink:
		return h.link(ctx, p, attempt, cmd)
	case identity.IntentReauthenticate:
		return h.reauthenticate(ctx, p, attempt, cmd)
	case identity.IntentTest:
		return h.test(ctx, p, attempt, cmd)
	}
	out := SignedIn{Kind: p.Kind}
	err = h.d.Tx.Within(ctx, func(ctx context.Context) error {
		var txErr error
		out.Cookie, txErr = h.signIn(ctx, p, *attempt.Claims, cmd)
		return txErr
	})
	var (
		refused *unresolved
		failure *SignInFailure
	)
	switch {
	case errors.As(err, &refused):
		return SignedIn{}, h.refuse(ctx, p, refused, cmd.RequestID)
	case errors.As(err, &failure):
		return SignedIn{}, err
	case err != nil:
		return SignedIn{}, fail(CodeSSOFailed, err)
	}
	out.ReturnTo = attempt.ReturnTo
	return out, nil
}

// failure returns what the sign-in page is told of the refusal.
func (u *unresolved) failure() error {
	switch {
	case errors.Is(u.err, identity.ErrGroupNotAllowed):
		return u.err
	case errors.Is(u.err, identity.ErrMemberDeactivated):
		return fail(CodeMemberDeactivated, u.err)
	case errors.Is(u.err, identity.ErrEmailNotAllowed):
		return &SignInFailure{Code: CodeEmailNotAllowed, Email: u.email, Cause: u.err}
	}
	return fail(CodeMemberNotFound, u.err)
}

// refuse returns the failure for a person no rule lets in, recording the
// failed sign-in of a member the instance knows them as. The reason is the
// member's status when it is what refuses them, as a password sign-in
// records it, not_linked for an active member, and group_not_allowed for one
// outside the required groups, whatever their status.
func (h *CompleteSignIn) refuse(ctx context.Context, p identity.Provider, u *unresolved, requestID string) error {
	refusal := u.failure()
	if !u.known {
		return refusal
	}
	reason := string(u.member.Status)
	switch {
	case errors.Is(u.err, identity.ErrGroupNotAllowed):
		reason = reasonGroupNotAllowed
	case u.member.Status == identity.MemberActive:
		reason = reasonNotLinked
	}
	if err := h.d.Tx.Within(context.WithoutCancel(ctx), func(ctx context.Context) error {
		return h.d.Members.RecordFailedSignIn(ctx, u.member, p.Kind, p.Slug, reason, requestID)
	}); err != nil {
		return errors.Join(refusal, err)
	}
	return refusal
}

// person is whom the claims of an attempt describe, as the instance knows them.
type person struct {
	// linked is the identity the subject is linked by, zero when it is not.
	linked identity.Identity
	// member is the member they were found to be, by their identity, the
	// external ID a directory gave them or their email; zero unless found.
	member MemberRecord
	found  bool
	// action is what a sign-in does with them, zero when it refuses them.
	action identity.ResolveAction
	// vouched is whether the provider vouches for them as the holder of the
	// member's email.
	vouched bool
}

// resolve finds the member claims describe and decides what a sign-in through
// p, which the unit of work ctx carries holds, does with them. It changes
// nothing. An error that refuses the person is an *unresolved or a
// *SignInFailure, and comes with whom they were found to be.
func (h *CompleteSignIn) resolve(ctx context.Context, p identity.Provider, claims identity.VerifiedClaims) (person, error) {
	var who person
	in := identity.ResolveInput{Provider: p, Claims: claims}
	found, err := h.d.Identities.IdentityBySubject(ctx, p.ID, claims.Subject)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return who, err
	}
	if err == nil {
		who.linked = found
		m, ok, memberErr := h.d.Members.MemberByID(ctx, found.Member)
		if memberErr != nil {
			return who, memberErr
		}
		if ok {
			who.member, who.found, in.Linked = m, true, &m.KnownMember
		}
	}
	if !who.found && claims.Subject != "" {
		m, ok, memberErr := h.d.Members.MemberByExternalID(ctx, p.Slug, claims.Subject)
		if memberErr != nil {
			return who, memberErr
		}
		if ok {
			who.member, who.found, in.Provisioned = m, true, &m.KnownMember
		}
	}
	if !who.found && claims.Email != "" {
		m, ok, memberErr := h.d.Members.MemberByEmail(ctx, claims.Email)
		if memberErr != nil {
			return who, memberErr
		}
		if ok {
			who.member, who.found, in.ByEmail = m, true, &m.KnownMember
		}
	}
	// An email of an enforced domain signs in through its provider only:
	// the email of the member the person resolves to, or the one they claim
	// when they resolve to none.
	email := claims.Email
	if who.found {
		email = who.member.Email
	}
	if err = refuseEnforced(ctx, h.d.Members, p, email); err != nil {
		return who, err
	}
	known := in.Linked != nil || in.Provisioned != nil || (in.ByEmail != nil && in.Vouched())
	// The groups are judged by the provider as it is held, so a sign-in that
	// waited for an edit requiring a group is held to it.
	if err = refuseOutsideGroups(p, claims); err != nil {
		return who, &unresolved{err: err, member: who.member, known: known}
	}
	res, err := identity.Resolve(in)
	if err != nil {
		return who, &unresolved{err: err, email: claims.Email, member: who.member, known: known}
	}
	who.action = res.Action
	who.vouched = who.found && in.Vouched() && identity.SameEmail(claims.Email, who.member.Email)
	return who, nil
}

// signIn resolves the person claims describe, and makes every change the
// sign-in asks for, in the unit of work ctx carries.
func (h *CompleteSignIn) signIn(ctx context.Context, p identity.Provider, claims identity.VerifiedClaims, cmd CompleteCommand) (secret.String, error) {
	// Every sign-in takes the locks in the one order every change of access
	// takes: the provider, then the instance admins, then the identity and
	// the member. Replacing the mappings holds the provider until it has run
	// them for every claim stored, so a sign-in waits for it and then applies
	// the new ones: otherwise it could store its claim just after the
	// replacement looked for claims, and apply the mappings that are gone.
	// Linking an identity or storing the claim refers to the provider's row,
	// so it is held before anything is written: two sign-ins that each
	// referred to it first would then wait on each other to hold it. The
	// instance admins come before the identity and the member: a change made
	// by an instance admin, by SCIM or by unlinking an identity holds them
	// while it waits for the member or the identity this sign-in already
	// holds, and a sign-in that gives the member access takes them after.
	if err := h.holdCreated(ctx, p, claims); err != nil {
		return secret.String{}, err
	}
	held, err := h.holdProvider(ctx, p.Slug, identity.IntentLogin)
	if err != nil {
		return secret.String{}, err
	}
	if err = h.d.Members.LockInstanceAdmins(ctx); err != nil {
		return secret.String{}, err
	}
	who, err := h.resolve(ctx, held, claims)
	if err != nil {
		return secret.String{}, err
	}
	linked, member := who.linked, who.member
	// Before the identity is linked and any group gives the member more: the
	// person proves to hold the member's email, which whoever created them
	// with a password never did. Somebody signing in through an identity that
	// names another address may be that creator, and ends nothing.
	if member.CreatorSetPassword && who.vouched {
		if err = h.d.Members.EndCreatorAccess(ctx, member.ID, linked.ID, p.Slug, cmd.RequestID); err != nil {
			return secret.String{}, err
		}
	}
	// A sign-in without a groups claim of a member the provider claimed groups
	// for before stores an empty claim. The member is asked whichever way
	// they were found: one whose identity was unlinked and who is linked again
	// by email keeps the claim stored before.
	claimedBefore := false
	if !claims.HasGroups && who.found {
		if claimedBefore, err = h.d.Mappings.HasGroupClaim(ctx, p.ID, member.ID); err != nil {
			return secret.String{}, err
		}
	}
	now := h.d.now()
	switch who.action {
	case identity.ActivateInvited, identity.ActivateLinked:
		activated, activateErr := h.d.Members.ActivateInvited(ctx, member.ID, p.Kind, p.Slug, cmd.RequestID)
		if errors.Is(activateErr, identity.ErrMemberNotFound) {
			// Accepted or deactivated since they were read: who they are
			// now is for the next sign-in to judge.
			return secret.String{}, &unresolved{err: activateErr}
		}
		if activateErr != nil {
			return secret.String{}, activateErr
		}
		member = activated
	case identity.Provision:
		if member, err = h.d.Members.ProvisionMember(ctx, claims.Email, claims.MemberName(), p.Kind, p.Slug, cmd.RequestID); err != nil {
			return secret.String{}, err
		}
	}
	switch who.action {
	case identity.Provision, identity.ActivateInvited, identity.LinkByEmail, identity.LinkProvisioned:
		linked = identity.Identity{
			ID: id.New[identity.Identity](h.d.IDs), Provider: p.ID, Subject: claims.Subject, Member: member.ID, LinkedAt: now,
		}
		if err = h.d.Identities.CreateIdentity(ctx, linked); err != nil {
			return secret.String{}, err
		}
		if err = h.recordLinked(ctx, now, p, linked, member, cmd.RequestID); err != nil {
			return secret.String{}, err
		}
	}
	if err = h.d.Identities.RecordIdentitySignIn(ctx, linked.ID, now); err != nil {
		return secret.String{}, err
	}
	if err = h.applyGroups(ctx, now, p, member, claims, claimedBefore, cmd.RequestID); err != nil {
		return secret.String{}, err
	}
	return h.d.Members.OpenSession(ctx, SessionRequest{
		Member: member, Kind: p.Kind, Provider: p.Slug, ClientIP: cmd.ClientIP, UserAgent: cmd.UserAgent, RequestID: cmd.RequestID,
	})
}

// holdCreated holds every provider a sign-in through p that ends the access of
// its member's creator unlinks an identity at, p among them, when the email
// claims hold names a member whose creator set their password: only their
// holder ends it. The settings come first, as holdProvider takes them.
func (h *CompleteSignIn) holdCreated(ctx context.Context, p identity.Provider, claims identity.VerifiedClaims) error {
	if claims.Email == "" {
		return nil
	}
	m, found, err := h.d.Members.MemberByEmail(ctx, claims.Email)
	if err != nil || !found || !m.CreatorSetPassword {
		return err
	}
	if _, err = h.d.Members.HoldAuthSettings(ctx); err != nil {
		return err
	}
	return holdProvidersOf(ctx, h.d.Providers, h.d.Identities, m.ID, p.Slug)
}

// applyGroups stores the groups the person claimed and gives member what the
// provider's mappings map them and the member's SCIM groups at the provider
// to, replacing what the provider granted before. A claim that is absent or
// not a list of strings counts as an empty list for a member the provider
// claimed groups for before (claimedBefore), because several providers leave
// the claim out when a person is in none of the groups they send, so keeping
// the stored one would keep a removed member's access for good. For a member
// it never claimed for no claim is stored, and the sign-in changes only what
// mappings of every member give, so a misconfigured identity provider cannot
// strip everyone of access they hold another way. The audit log records the
// missing claim either way when a mapping names a group: without one nobody's
// access waits for groups, and a provider that sends none is as it should be.
func (h *CompleteSignIn) applyGroups(ctx context.Context, now time.Time, p identity.Provider, member MemberRecord,
	claims identity.VerifiedClaims, claimedBefore bool, requestID string,
) error {
	mappings, err := h.d.Mappings.GroupMappings(ctx, p.ID)
	if err != nil {
		return err
	}
	mapsGroups := slices.ContainsFunc(mappings, func(m identity.GroupMapping) bool { return !m.AllMembers })
	mapsEverybody := slices.ContainsFunc(mappings, func(m identity.GroupMapping) bool { return m.AllMembers })
	if !claims.HasGroups && mapsGroups {
		if err = h.recordMissingClaim(ctx, now, p, member, claimedBefore, requestID); err != nil {
			return err
		}
		if !claimedBefore {
			h.d.Logger.WarnContext(ctx, "the groups claim is missing or is not a list of strings, so the member keeps the access the provider granted",
				"provider", p.Slug, "member", member.ID.String())
		}
	}
	switch {
	case claims.HasGroups:
		err = h.d.Mappings.StoreGroupClaim(ctx, p.ID, member.ID, claims.Groups, now)
	case claimedBefore:
		err = h.d.Mappings.StoreGroupClaim(ctx, p.ID, member.ID, nil, now)
	case !mapsEverybody:
		return nil
	}
	if err != nil {
		return err
	}
	if len(mappings) == 0 {
		// Nothing is mapped, so nothing was granted: editing the mappings
		// runs them for everyone the provider knows.
		return nil
	}
	// The member's SCIM groups at the provider count beside the claim, so a
	// sign-in keeps what a SCIM group grants and a SCIM change what a claim
	// grants.
	membership, err := h.d.Mappings.MembershipOf(ctx, p.ID, member.ID)
	if err != nil {
		return err
	}
	deps := GroupMappingDeps{Access: h.d.Access, Logger: h.d.Logger}
	_, err = deps.replaceAccess(ctx, p, member.ID, mappings, membership, governance.Actor{}, requestID)
	return err
}

// recordMissingClaim records auth.groups_claim_missing: the member, as the
// person who signed in, came back from a provider that maps groups and no usable
// groups claim; treated_as_empty says whether that took their provider-granted
// access away or left it as it was.
func (h *CompleteSignIn) recordMissingClaim(ctx context.Context, now time.Time, p identity.Provider, m MemberRecord, treatedAsEmpty bool, requestID string) error {
	req := governance.Request{
		Actor: governance.Actor{Kind: governance.ActorMember, ID: m.ID.String(), Name: m.DisplayName, MemberID: m.ID.String()},
		ID:    requestID,
	}
	entry, err := governance.NewEntry(id.New[governance.Entry](h.d.IDs), now, req, governance.Record{
		Action: "auth.groups_claim_missing",
		Entity: governance.Entity{Kind: "member", ID: m.ID.String(), Key: m.Email},
		After:  map[string]any{"provider": p.Slug, "member_email": m.Email, "treated_as_empty": treatedAsEmpty},
	})
	if err != nil {
		return err
	}
	return h.d.Audit.Record(ctx, entry)
}

// recordLinked records identity.linked: the member, as the person who signed
// in, linked the subject.
func (h *CompleteSignIn) recordLinked(ctx context.Context, now time.Time, p identity.Provider, i identity.Identity, m MemberRecord, requestID string) error {
	req := governance.Request{
		Actor: governance.Actor{Kind: governance.ActorMember, ID: m.ID.String(), Name: m.DisplayName, MemberID: m.ID.String()},
		ID:    requestID,
	}
	entry, err := governance.NewEntry(id.New[governance.Entry](h.d.IDs), now, req, governance.Record{
		Action: "identity.linked",
		Entity: governance.Entity{Kind: "identity", ID: i.ID.String(), Key: p.Slug},
		After: map[string]any{
			"provider": p.Slug, "subject": i.Subject, "member_id": m.ID.String(), "member_email": m.Email,
		},
	})
	if err != nil {
		return err
	}
	return h.d.Audit.Record(ctx, entry)
}
