package access

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/netip"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// ErrPasskeyEnrolmentRequired answers the right password of a member who
// holds no passkey and of whom the instance requires one.
var ErrPasskeyEnrolmentRequired = apperrors.Unauthenticated("passkey_enrolment_required",
	"this instance requires a passkey with your password: register one to sign in")

// PendingSignInBegun is a pending sign-in just begun, for the browser the
// password was given in.
type PendingSignInBegun struct {
	Purpose access.PendingPurpose
	// Cookie binds it to the browser for Lifetime.
	Cookie   secret.String
	Lifetime time.Duration
}

// Refusal is what the browser is answered instead of a session: what the
// member still owes.
func (p PendingSignInBegun) Refusal() error {
	if p.Purpose == access.PendingEnrol {
		return ErrPasskeyEnrolmentRequired
	}
	return ErrSecondFactorRequired
}

// signInDevice is the device a member signs in on, and the request signing
// them in.
type signInDevice struct {
	ClientIP  netip.Addr
	UserAgent string
	RequestID string
}

// afterPasswordStore is what signing a member in once their password proved
// right needs.
type afterPasswordStore interface {
	PasskeyReader
	sessionOpener
	CreatePendingSignIn(ctx context.Context, p access.PendingSignIn) error
}

// afterPassword signs a member in once their password proved right, however
// it was given: at sign-in, with a password reset or with an invitation.
type afterPassword struct {
	store  afterPasswordStore
	ids    *id.Source
	random io.Reader
	key    []byte
}

// givenPassword is a password that proved right.
type givenPassword struct {
	member access.Member
	source access.PendingSource
	device signInDevice
	at     time.Time
}

// open opens the session of the member who gave the password, or begins a
// pending sign-in when they still owe a passkey, in the unit of work ctx
// carries, which holds settings shared and the member locked. It returns what
// to record: auth.signed_in for a session, auth.sign_in_pending for a pending
// sign-in, so that the log tells of a password someone knows even when the
// passkey never follows.
func (a afterPassword) open(ctx context.Context, settings access.AuthSettings, in givenPassword) (SignInResult, []governance.Record, error) {
	held, err := a.store.Passkeys(ctx, in.member.ID)
	if err != nil {
		return SignInResult{}, nil, err
	}
	if purpose, owed := settings.OwedAfterPassword(in.member, len(held)); owed {
		pending, cookie := access.NewPendingSignIn(id.New[access.PendingSignIn](a.ids), access.NewPendingSignInInput{
			Member: in.member.ID, Purpose: purpose, Source: in.source, Now: in.at,
		}, a.random)
		begun := PendingSignInBegun{Purpose: purpose, Cookie: cookie, Lifetime: access.PendingSignInLifetime}
		return SignInResult{Pending: &begun}, []governance.Record{
			authRecord("auth.sign_in_pending", in.member, map[string]any{"purpose": purpose, "source": in.source}),
		}, a.store.CreatePendingSignIn(ctx, pending)
	}
	session, cookie := access.NewSession(id.New[access.Session](a.ids), access.NewSessionInput{
		Member: in.member.ID, Method: access.SignInLocal, ClientIP: in.device.ClientIP, UserAgent: in.device.UserAgent,
		Timeouts: settings.SessionTimeouts(), Now: in.at,
	}, a.random, a.key)
	return SignInResult{Caller: access.SessionCaller(session, in.member), Cookie: cookie},
		[]governance.Record{authRecord("auth.signed_in", in.member, nil)}, openSession(ctx, a.store, session)
}

// SecondFactorStore is what finishing a pending sign-in needs.
type SecondFactorStore interface {
	SourceThrottleStore
	AuthSettingsSharer
	sessionOpener
	// PendingSignIn returns the pending sign-in for purpose that the cookie
	// hashing to cookie binds to a browser, and its member; ErrNotFound when
	// there is none.
	PendingSignIn(ctx context.Context, purpose access.PendingPurpose, cookie access.PendingCookieHash) (access.PendingSignIn, access.Member, error)
	// FailPendingSignIn counts one more wrong answer to pending.
	FailPendingSignIn(ctx context.Context, pending access.PendingSignInID) error
	// TakePendingSignIn deletes and returns pending; ErrNotFound when there
	// is none.
	TakePendingSignIn(ctx context.Context, pending access.PendingSignInID) (access.PendingSignIn, error)
	// LockMember returns member, locked until the unit of work ends, and
	// whether they hold a password; ErrNotFound when there is none.
	LockMember(ctx context.Context, member access.MemberID) (access.Member, bool, error)
	// SavePasskeyUse stores what using p changed: its signature count,
	// whether it is backed up and when it was last used.
	SavePasskeyUse(ctx context.Context, p access.Passkey) error
}

// SecondFactorDeps are what finishing a pending sign-in works with: what
// managing passkeys takes, and what opening a session does.
type SecondFactorDeps struct {
	Passkeys PasskeyDeps
	Store    SecondFactorStore
	// Settings say whether a password is still a way in.
	Settings AuthSettingsReader
	// Key signs session cookies.
	Key    []byte
	Logger *slog.Logger
}

// foundSignIn is a pending sign-in with its member and the passkeys they hold.
type foundSignIn struct {
	pending access.PendingSignIn
	member  access.Member
	held    []access.Passkey
}

// find returns the pending sign-in for purpose that cookie binds to the
// caller's browser; access.ErrSignInExpired when the browser holds none that
// can be finished. One overtaken by a change of the member's password, status
// or passkeys is refused here already, so that nobody is asked for a passkey
// that could not finish it, and no answer to it counts as a wrong one. A
// password the settings refuse by now is refused as a sign-in with it is. While
// passkeys are switched off there is none to finish: giving the password again
// is enough.
func (d SecondFactorDeps) find(ctx context.Context, purpose access.PendingPurpose, cookie string) (foundSignIn, error) {
	settings, err := d.Settings.AuthSettings(ctx)
	if err != nil {
		return foundSignIn{}, err
	}
	if !settings.Features.Has(access.FeaturePasskeys) {
		return foundSignIn{}, access.ErrSignInExpired
	}
	if err = d.Passkeys.WebAuthn.Available(); err != nil {
		return foundSignIn{}, err
	}
	cookieHash, ok := access.ParsePendingCookie(cookie)
	if !ok {
		return foundSignIn{}, access.ErrSignInExpired
	}
	pending, member, err := d.Store.PendingSignIn(ctx, purpose, cookieHash)
	if errors.Is(err, ErrNotFound) || (err == nil && !pending.Open(d.Passkeys.Clock.Now())) {
		return foundSignIn{}, access.ErrSignInExpired
	}
	if err != nil {
		return foundSignIn{}, err
	}
	if err = settings.PasswordRefusal(member.Email); err != nil {
		return foundSignIn{}, err
	}
	held, err := d.Passkeys.Store.Passkeys(ctx, member.ID)
	if err != nil {
		return foundSignIn{}, err
	}
	if !pending.Stands(member, len(held)) {
		return foundSignIn{}, access.ErrSignInExpired
	}
	return foundSignIn{pending: pending, member: member, held: held}, nil
}

// take uses up pending and returns the settings in force and its member, in
// the unit of work ctx carries. The answer was verified outside it, so the
// settings, the member, their password, their passkeys or the pending sign-in
// may have changed since: the settings are held and the member locked, and
// each is judged again. A password set or removed since deleted pending.
func (d SecondFactorDeps) take(ctx context.Context, pending access.PendingSignIn, now time.Time) (access.AuthSettings, access.Member, error) {
	settings, err := d.Store.ShareAuthSettings(ctx)
	if err != nil {
		return access.AuthSettings{}, access.Member{}, err
	}
	if !settings.Features.Has(access.FeaturePasskeys) {
		return access.AuthSettings{}, access.Member{}, access.ErrSignInExpired
	}
	member, _, err := d.Store.LockMember(ctx, pending.Member)
	if err != nil {
		return access.AuthSettings{}, access.Member{}, err
	}
	if err = settings.PasswordRefusal(member.Email); err != nil {
		return access.AuthSettings{}, access.Member{}, err
	}
	taken, err := d.Store.TakePendingSignIn(ctx, pending.ID)
	if errors.Is(err, ErrNotFound) {
		return access.AuthSettings{}, access.Member{}, access.ErrSignInExpired
	}
	if err != nil {
		return access.AuthSettings{}, access.Member{}, err
	}
	held, err := d.Passkeys.Store.Passkeys(ctx, member.ID)
	if err != nil {
		return access.AuthSettings{}, access.Member{}, err
	}
	if !taken.Open(now) || !taken.Stands(member, len(held)) {
		return access.AuthSettings{}, access.Member{}, access.ErrSignInExpired
	}
	return settings, member, nil
}

// open opens the session of member, whose password passkey confirmed, in the
// unit of work ctx carries, and returns it with the auth.signed_in to record.
func (d SecondFactorDeps) open(ctx context.Context, settings access.AuthSettings, member access.Member, passkey access.PasskeyID,
	device signInDevice, now time.Time,
) (SignInResult, governance.Record, error) {
	session, cookie := access.NewSession(id.New[access.Session](d.Passkeys.IDs), access.NewSessionInput{
		Member: member.ID, Method: access.SignInLocal, SecondFactor: access.SecondFactorPasskey,
		ClientIP: device.ClientIP, UserAgent: device.UserAgent, Timeouts: settings.SessionTimeouts(), Now: now,
	}, d.Passkeys.Random, d.Key)
	return SignInResult{Caller: access.SessionCaller(session, member), Cookie: cookie},
		authRecord("auth.signed_in", member, map[string]any{"second_factor": access.SecondFactorPasskey, "passkey_id": passkey.String()}),
		openSession(ctx, d.Store, session)
}

// BeginSecondFactor begins confirming the password of a pending sign-in.
type BeginSecondFactor struct{ d SecondFactorDeps }

// NewBeginSecondFactor returns the handler.
func NewBeginSecondFactor(d SecondFactorDeps) *BeginSecondFactor { return &BeginSecondFactor{d: d} }

// Handle begins a ceremony the browser holding the pending sign-in of cookie
// answers with a passkey of its member. A member whose passkeys were removed
// since has nothing to confirm with: access.ErrSignInExpired, and giving the
// password again finds what they owe now.
func (h *BeginSecondFactor) Handle(ctx context.Context, cookie string) (PasskeyCeremony, error) {
	found, err := h.d.find(ctx, access.PendingSecondFactor, cookie)
	if err != nil {
		return PasskeyCeremony{}, err
	}
	p := h.d.Passkeys
	return beginCeremony(ctx, p.Store, p.Clock, p.IDs, p.Random, access.CeremonySecondFactor, found.member.ID,
		func(challenge []byte) (json.RawMessage, error) {
			return p.WebAuthn.RequestOptions(found.member, challenge, found.held)
		})
}

// ConfirmSecondFactor finishes a pending sign-in with a passkey its member
// holds.
type ConfirmSecondFactor struct{ d SecondFactorDeps }

// NewConfirmSecondFactor returns the handler.
func NewConfirmSecondFactor(d SecondFactorDeps) *ConfirmSecondFactor {
	return &ConfirmSecondFactor{d: d}
}

// ConfirmSecondFactorCommand is the answer of an authenticator to the ceremony
// the browser began.
type ConfirmSecondFactorCommand struct {
	// Pending is the pending sign-in's cookie the browser sent, and Cookie the
	// ceremony's, "" for none.
	Pending    string
	Cookie     string
	Credential json.RawMessage
	// ClientIP and UserAgent describe the device signing in.
	ClientIP  netip.Addr
	UserAgent string
	RequestID string
}

// Handle opens the session the pending sign-in waited for, confirmed by the
// passkey that answered, and records auth.signed_in. An answer that proves
// nothing is refused ErrPasskeyNotAccepted, recorded as auth.sign_in_failed
// and counted against the source, as at a sign-in with a passkey alone, and
// against the pending sign-in, which the fifth ends.
func (h *ConfirmSecondFactor) Handle(ctx context.Context, cmd ConfirmSecondFactorCommand) (SignInResult, error) {
	found, err := h.d.find(ctx, access.PendingSecondFactor, cmd.Pending)
	if err != nil {
		return SignInResult{}, err
	}
	p := h.d.Passkeys
	reserved, err := h.d.Store.ReserveSourceAttempt(ctx, access.NewAttempt("", cmd.ClientIP, p.Clock.Now()))
	if err != nil {
		return SignInResult{}, err
	}
	if refusal := reserved.Refusal(); refusal != nil {
		return SignInResult{}, releaseAttempt(ctx, p.Tx, h.d.Store, reserved, refusal)
	}
	res, err := h.attempt(ctx, cmd, found, reserved)
	switch {
	case errors.Is(err, access.ErrPasskeyCopied):
		return SignInResult{}, h.fail(ctx, cmd, found, reasonPasskeyCopied, err)
	case errors.Is(err, ErrPasskeyRefused):
		return SignInResult{}, h.fail(ctx, cmd, found, reasonWrongPasskey, err)
	case err != nil:
		// The answer proved right, or was never judged: no wrong attempt.
		return SignInResult{}, releaseAttempt(ctx, p.Tx, h.d.Store, reserved, err)
	}
	return res, nil
}

// attempt verifies the answer and opens the session of the member it confirms,
// taking back the source's failure; ErrPasskeyRefused or
// access.ErrPasskeyCopied when it proves nothing.
func (h *ConfirmSecondFactor) attempt(ctx context.Context, cmd ConfirmSecondFactorCommand, found foundSignIn, reserved access.Reservation,
) (SignInResult, error) {
	p := h.d.Passkeys
	ceremony, err := takeCeremony(ctx, p.Store, access.CeremonySecondFactor, found.member.ID, cmd.Cookie, p.Clock.Now())
	if errors.Is(err, ErrNotFound) {
		// Late, sent before or begun in another browser.
		return SignInResult{}, ErrPasskeyRefused
	}
	if err != nil {
		return SignInResult{}, err
	}
	assertion, err := p.WebAuthn.VerifyAssertion(found.member, ceremony.Challenge, found.held, cmd.Credential)
	if err != nil {
		return SignInResult{}, err
	}
	var res SignInResult
	if err := p.Tx.Within(ctx, func(ctx context.Context) error {
		now := p.Clock.Now()
		settings, holder, err := h.d.take(ctx, found.pending, now)
		if err != nil {
			return err
		}
		used, err := usePasskey(ctx, p.Store, h.d.Logger, holder.ID, assertion, now, cmd.RequestID)
		if err != nil {
			return err
		}
		if err = h.d.Store.SavePasskeyUse(ctx, used); err != nil {
			return err
		}
		if err = h.d.Store.ReleaseAttempt(ctx, reserved); err != nil {
			return err
		}
		var signedIn governance.Record
		res, signedIn, err = h.d.open(ctx, settings, holder, used.ID,
			signInDevice{ClientIP: cmd.ClientIP, UserAgent: cmd.UserAgent, RequestID: cmd.RequestID}, now)
		if err != nil {
			return err
		}
		return recordAll(ctx, p.Audit, p.IDs, now, governance.Request{Actor: memberActor(holder), ID: cmd.RequestID}, signedIn)
	}); err != nil {
		return SignInResult{}, err
	}
	return res, nil
}

// fail counts the wrong answer against the pending sign-in found and records
// the failed sign-in of its member with its true reason, and returns the
// refusal, caused by cause.
func (h *ConfirmSecondFactor) fail(ctx context.Context, cmd ConfirmSecondFactorCommand, found foundSignIn, reason string, cause error) error {
	p := h.d.Passkeys
	if err := p.Tx.Within(ctx, func(ctx context.Context) error {
		if err := h.d.Store.FailPendingSignIn(ctx, found.pending.ID); err != nil {
			return err
		}
		return recordAll(ctx, p.Audit, p.IDs, p.Clock.Now(), governance.Request{Actor: memberActor(found.member), ID: cmd.RequestID},
			authRecord("auth.sign_in_failed", found.member, map[string]any{"second_factor": access.SecondFactorPasskey, "reason": reason}))
	}); err != nil {
		return err
	}
	return ErrPasskeyNotAccepted.WithCause(cause)
}

// BeginPasskeyEnrolment begins registering the first passkey of a pending
// sign-in's member.
type BeginPasskeyEnrolment struct{ d SecondFactorDeps }

// NewBeginPasskeyEnrolment returns the handler.
func NewBeginPasskeyEnrolment(d SecondFactorDeps) *BeginPasskeyEnrolment {
	return &BeginPasskeyEnrolment{d: d}
}

// Handle begins a ceremony the browser holding the pending sign-in of cookie
// creates a passkey in.
func (h *BeginPasskeyEnrolment) Handle(ctx context.Context, cookie string) (PasskeyCeremony, error) {
	found, err := h.d.find(ctx, access.PendingEnrol, cookie)
	if err != nil {
		return PasskeyCeremony{}, err
	}
	return h.d.Passkeys.beginCreation(ctx, access.CeremonyEnrol, found.member)
}

// EnrolPasskey finishes a pending sign-in by registering the first passkey of
// its member.
type EnrolPasskey struct{ d SecondFactorDeps }

// NewEnrolPasskey returns the handler.
func NewEnrolPasskey(d SecondFactorDeps) *EnrolPasskey { return &EnrolPasskey{d: d} }

// EnrolPasskeyCommand is the answer of an authenticator to the ceremony the
// browser began.
type EnrolPasskeyCommand struct {
	// Pending is the pending sign-in's cookie the browser sent, and Cookie the
	// ceremony's, "" for none.
	Pending    string
	Cookie     string
	Credential json.RawMessage
	// Name is the passkey's, nil to name it after the platform UserAgent
	// names.
	Name *string
	// ClientIP and UserAgent describe the device signing in.
	ClientIP  netip.Addr
	UserAgent string
	RequestID string
}

// Handle registers the passkey the answer proves and opens the session the
// pending sign-in waited for, confirmed by it, recording passkey.registered
// and auth.signed_in and mailing the member. The name is judged before the
// ceremony is used up, and an answer that proves no passkey leaves the pending
// sign-in open.
//
// Enrolment trusts the password alone, so it adds the first passkey only: a
// member who registered one since is asked for that one instead, and whoever
// else holds their password adds none beside it.
func (h *EnrolPasskey) Handle(ctx context.Context, cmd EnrolPasskeyCommand) (SignInResult, error) {
	found, err := h.d.find(ctx, access.PendingEnrol, cmd.Pending)
	if err != nil {
		return SignInResult{}, err
	}
	name, err := access.NewPasskeyName(cmd.Name, cmd.UserAgent)
	if err != nil {
		return SignInResult{}, err
	}
	p := h.d.Passkeys
	now := p.Clock.Now()
	passkey, err := p.created(ctx, access.CeremonyEnrol, found.member, cmd.Cookie, cmd.Credential, name, now)
	if err != nil {
		return SignInResult{}, err
	}
	var res SignInResult
	if err := p.Tx.Within(ctx, func(ctx context.Context) error {
		settings, holder, err := h.d.take(ctx, found.pending, now)
		if err != nil {
			return err
		}
		registered, err := p.add(ctx, holder, passkey, cmd.ClientIP, cmd.RequestID)
		if err != nil {
			return err
		}
		var signedIn governance.Record
		res, signedIn, err = h.d.open(ctx, settings, holder, passkey.ID,
			signInDevice{ClientIP: cmd.ClientIP, UserAgent: cmd.UserAgent, RequestID: cmd.RequestID}, now)
		if err != nil {
			return err
		}
		return recordAll(ctx, p.Audit, p.IDs, now, governance.Request{Actor: memberActor(holder), ID: cmd.RequestID}, registered, signedIn)
	}); err != nil {
		return SignInResult{}, err
	}
	return res, nil
}
