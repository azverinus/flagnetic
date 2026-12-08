package access

import (
	"context"
	"errors"
	"io"
	"net/netip"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// SSOStore is what single sign-on needs of the stored members and sessions.
type SSOStore interface {
	// MemberByEmail returns the member whose email is email whatever its
	// case, with their password hash ("" for none); ErrNotFound when none.
	MemberByEmail(ctx context.Context, email string) (access.Member, string, error)
	// MemberByID returns the member; ErrNotFound when none has the identifier.
	MemberByID(ctx context.Context, member access.MemberID) (access.Member, error)
	// MemberByExternalID returns the member the provider with this slug
	// provisioned with externalID; ErrNotFound when none.
	MemberByExternalID(ctx context.Context, provider, externalID string) (access.Member, error)
	CreateMember(ctx context.Context, m access.Member, passwordHash string) error
	// LockMember returns the member, locked until the unit of work ends, and
	// whether they hold a password; ErrNotFound when none has the identifier.
	LockMember(ctx context.Context, member access.MemberID) (access.Member, bool, error)
	AuthSettingsSharer
	// LockInstanceAdmins serializes, until the unit of work ends, every
	// change that could leave the instance without an active instance admin.
	LockInstanceAdmins(ctx context.Context) error
	// PendingInvitation returns the latest invitation of member not consumed
	// yet, expired or not, locked until the unit of work ends; ErrNotFound
	// when the member has none.
	PendingInvitation(ctx context.Context, member access.MemberID) (access.Invitation, error)
	SaveMember(ctx context.Context, m access.Member, at time.Time) error
	// ConsumeInvitations marks every open invitation of member consumed at
	// at and returns how many it marked.
	ConsumeInvitations(ctx context.Context, member access.MemberID, at time.Time) (int, error)
	invitationGrantStore
	RecordSignIn(ctx context.Context, member access.MemberID, at time.Time) error
	knownSourceRecorder
	CreateSession(ctx context.Context, s access.Session) error
	sessionReauthenticator
	// RevokeProviderSessions ends every session of member opened through the
	// provider with this slug and not ended yet at at, and returns how many
	// it ended.
	RevokeProviderSessions(ctx context.Context, member access.MemberID, provider string, at time.Time) (int, error)
}

// SSO is what the identity context asks of the access context to sign a
// person in through an auth provider: the members it knows, a member
// provisioned on first sign-in, and the session that opens. Each method acts
// in the unit of work its context carries, so the identity context makes all
// of a sign-in's changes in one transaction.
type SSO struct {
	store    SSOStore
	settings AuthSettingsReader
	audit    AuditLog
	clock    clock.Clock
	ids      *id.Source
	random   io.Reader
	key      []byte
}

// NewSSO returns the service, whose session cookies are drawn from random and
// signed with key.
func NewSSO(store SSOStore, settings AuthSettingsReader, audit AuditLog, c clock.Clock, ids *id.Source, random io.Reader, key []byte) *SSO {
	return &SSO{store: store, settings: settings, audit: audit, clock: c, ids: ids, random: random, key: key}
}

// MemberByEmail returns the member holding email, whatever its case; false
// when none does.
func (s *SSO) MemberByEmail(ctx context.Context, email string) (access.Member, bool, error) {
	m, _, err := s.store.MemberByEmail(ctx, email)
	if errors.Is(err, ErrNotFound) {
		return access.Member{}, false, nil
	}
	return m, err == nil, err
}

// MemberByID returns the member; false when none has the identifier.
func (s *SSO) MemberByID(ctx context.Context, member access.MemberID) (access.Member, bool, error) {
	m, err := s.store.MemberByID(ctx, member)
	if errors.Is(err, ErrNotFound) {
		return access.Member{}, false, nil
	}
	return m, err == nil, err
}

// MemberByExternalID returns the member the provider with this slug
// provisioned with externalID as their external ID; false when none.
func (s *SSO) MemberByExternalID(ctx context.Context, provider, externalID string) (access.Member, bool, error) {
	m, err := s.store.MemberByExternalID(ctx, provider, externalID)
	if errors.Is(err, ErrNotFound) {
		return access.Member{}, false, nil
	}
	return m, err == nil, err
}

// ProvisionMember creates the active member a first sign-in through provider
// asks for, without a password, and records member.provisioned with the new
// member as its actor: they provisioned themself by signing in.
func (s *SSO) ProvisionMember(ctx context.Context, email, displayName string, method access.SignInMethod, provider, requestID string) (access.Member, error) {
	now := s.clock.Now()
	m, err := access.NewProvisionedMember(id.New[access.Member](s.ids), email, displayName, now)
	if err != nil {
		return access.Member{}, err
	}
	if err = s.store.CreateMember(ctx, m, ""); err != nil {
		return access.Member{}, err
	}
	err = s.record(ctx, now, governance.Request{Actor: memberActor(m), ID: requestID}, governance.Record{
		Action: "member.provisioned",
		Entity: memberEntity(m),
		After:  map[string]any{"email": m.Email, "display_name": m.DisplayName, "method": string(method), "provider": provider},
	})
	return m, err
}

// PreviewMember returns the member ProvisionMember would create, without an
// identifier and stored nowhere; its refusal of an address no member can have.
func (s *SSO) PreviewMember(email, displayName string) (access.Member, error) {
	return access.NewProvisionedMember(access.MemberID{}, email, displayName, s.clock.Now())
}

// ErrNotInvited refuses activating a member who is no longer invited: they
// accepted their invitation, or were deactivated, since they were read.
var ErrNotInvited = errors.New("access: the member is not invited")

// SSOActivation is an invited member activated by signing in through an
// auth provider.
type SSOActivation struct {
	Member access.MemberID
	// Method is the protocol of the auth provider, Provider its slug.
	Method    access.SignInMethod
	Provider  string
	RequestID string
}

// ActivateInvited makes the invited member active, as accepting their
// invitation does: their invitations are consumed, and their pending one,
// while it is open, makes the grant it carries. An expired one activates
// them all the same, granting nothing: the provider vouching for them proves
// what the link would have. It records member.invitation_accepted with the
// method and the provider, by the member. A member who is no longer invited
// is ErrNotInvited. The member is locked before their invitation, the order
// accepting and reissuing take.
func (s *SSO) ActivateInvited(ctx context.Context, in SSOActivation) (access.Member, error) {
	m, _, err := s.store.LockMember(ctx, in.Member)
	if errors.Is(err, ErrNotFound) {
		return access.Member{}, ErrNotInvited
	}
	if err != nil {
		return access.Member{}, err
	}
	if m.Status != access.MemberInvited {
		return access.Member{}, ErrNotInvited
	}
	now := s.clock.Now()
	pending, err := s.store.PendingInvitation(ctx, m.ID)
	live := err == nil && pending.Open(now, m)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return access.Member{}, err
	}
	joined := m.Joined()
	if err = s.store.SaveMember(ctx, joined, now); err != nil {
		return access.Member{}, err
	}
	if _, err = s.store.ConsumeInvitations(ctx, m.ID, now); err != nil {
		return access.Member{}, err
	}
	err = recordAll(ctx, s.audit, s.ids, now, governance.Request{Actor: memberActor(joined), ID: in.RequestID}, governance.Record{
		Action: "member.invitation_accepted", Entity: memberEntity(joined),
		Before: map[string]any{"status": m.Status},
		After:  map[string]any{"status": joined.Status, "method": string(in.Method), "provider": in.Provider},
	})
	if err != nil || !live {
		return joined, err
	}
	return joined, grantInvitation(ctx, s.store, s.audit, s.ids, pending, joined, in.RequestID, now)
}

// SSOSignIn is one single sign-on opening a session.
type SSOSignIn struct {
	Member access.Member
	// Method is the protocol of the auth provider the member signed in
	// through.
	Method access.SignInMethod
	// Provider is the slug of the auth provider the member signed in through.
	Provider string
	// ClientIP and UserAgent describe the device signing in.
	ClientIP  netip.Addr
	UserAgent string
	RequestID string
}

// OpenSession opens the session of a member who proved who they are to an
// auth provider, records their sign-in and the source it came from, and
// returns the value of its cookie, which is handed to the browser and never
// stored. It records auth.signed_in with the method and the provider. The
// member is locked and read again first, the order deactivating takes: a
// session opened while the member is deactivated would survive their
// session revocation and live again when they are reactivated, so a member
// no longer active is refused ErrSessionExpired.
func (s *SSO) OpenSession(ctx context.Context, in SSOSignIn) (secret.String, error) {
	// The settings are read where the session is stored, held against a
	// change: one that enforced the member's domain to another provider
	// meanwhile refuses the sign-in, and one that comes after sees the
	// session and ends it.
	settings, err := s.store.ShareAuthSettings(ctx)
	if err != nil {
		return secret.String{}, err
	}
	current, _, err := s.store.LockMember(ctx, in.Member.ID)
	if errors.Is(err, ErrNotFound) || (err == nil && current.Status != access.MemberActive) {
		return secret.String{}, access.ErrSessionExpired
	}
	if err != nil {
		return secret.String{}, err
	}
	if err = settings.SessionRefusal(in.Method, in.Provider, current.Email); err != nil {
		return secret.String{}, err
	}
	now := s.clock.Now()
	session, cookie := access.NewSession(id.New[access.Session](s.ids), access.NewSessionInput{
		Member: in.Member.ID, Method: in.Method, Provider: in.Provider, ClientIP: in.ClientIP, UserAgent: in.UserAgent,
		Timeouts: settings.SessionTimeouts(), Now: now,
	}, s.random, s.key)
	if err = s.store.RecordSignIn(ctx, session.Member, now); err != nil {
		return secret.String{}, err
	}
	if err = recordKnownSource(ctx, s.store, session.Member, session.ClientIP, now); err != nil {
		return secret.String{}, err
	}
	if err = s.store.CreateSession(ctx, session); err != nil {
		return secret.String{}, err
	}
	return cookie, s.record(ctx, now, governance.Request{Actor: memberActor(in.Member), ID: in.RequestID}, ssoRecord(
		"auth.signed_in", in.Member, in.Method, in.Provider, nil))
}

// SSOReauthentication is a member proving again, through an auth provider,
// who they are.
type SSOReauthentication struct {
	// Member is held locked by the unit of work.
	Member access.Member
	// Session is the session of theirs they proved it in.
	Session access.SessionID
	// Method is the protocol of the auth provider, Provider its slug.
	Method    access.SignInMethod
	Provider  string
	RequestID string
}

// Reauthenticate records that the member proved who they are in their
// session, and auth.reauthenticated with the method and the provider. A
// provider that may not sign the member in does not vouch for them either:
// an email whose domain is enforced to another one is refused sso_required.
// A session that ended meanwhile is refused session_expired.
func (s *SSO) Reauthenticate(ctx context.Context, in SSOReauthentication) error {
	settings, err := s.store.ShareAuthSettings(ctx)
	if err != nil {
		return err
	}
	if err = settings.ProviderRefusal(in.Member.Email, in.Provider); err != nil {
		return err
	}
	now := s.clock.Now()
	if err = reauthenticateSession(ctx, s.store, in.Member, in.Session, settings, now); err != nil {
		return err
	}
	return s.record(ctx, now, governance.Request{Actor: memberActor(in.Member), ID: in.RequestID}, ssoRecord(
		"auth.reauthenticated", in.Member, in.Method, in.Provider, nil))
}

// LockInstanceAdmins serializes, until the unit of work ends, every change
// that could leave the instance without an active instance admin. It is
// taken before a member's lock, the order every change of access takes.
func (s *SSO) LockInstanceAdmins(ctx context.Context) error {
	return s.store.LockInstanceAdmins(ctx)
}

// RevokeProviderSessions ends every session of member opened through the
// provider with this slug, so a person who no longer has an identity there
// does not stay signed in through it; it returns how many it ended.
func (s *SSO) RevokeProviderSessions(ctx context.Context, member access.MemberID, provider string) (int, error) {
	return s.store.RevokeProviderSessions(ctx, member, provider, s.clock.Now())
}

// EnforcedProvider returns the slug of the auth provider email's domain is
// enforced to; "" when it is not.
func (s *SSO) EnforcedProvider(ctx context.Context, email string) (string, error) {
	settings, err := s.settings.AuthSettings(ctx)
	if err != nil {
		return "", err
	}
	d, _ := settings.EnforcedFor(email)
	return d.Provider, nil
}

// RecordFailedSignIn records auth.sign_in_failed for a member known to the
// instance who could not sign in through provider, with reason.
func (s *SSO) RecordFailedSignIn(ctx context.Context, member access.Member, method access.SignInMethod, provider, reason, requestID string) error {
	return s.record(ctx, s.clock.Now(), governance.Request{Actor: memberActor(member), ID: requestID},
		ssoRecord("auth.sign_in_failed", member, method, provider, map[string]any{"reason": reason}))
}

func (s *SSO) record(ctx context.Context, now time.Time, req governance.Request, r governance.Record) error {
	entry, err := governance.NewEntry(id.New[governance.Entry](s.ids), now, req, r)
	if err != nil {
		return err
	}
	return s.audit.Record(ctx, entry)
}

// HoldAuthSettings holds the auth settings against a change until the unit
// of work ends, as OpenSession does: a sign-in takes it before locking
// anything else, the order a change of the settings or of a provider takes. It
// returns the experimental features that are on, as stored.
func (s *SSO) HoldAuthSettings(ctx context.Context) (access.FeaturesOn, error) {
	settings, err := s.store.ShareAuthSettings(ctx)
	return settings.Features, err
}

// sessionRecord is the audit record of action, a sign-out, of m and the
// session s they ended: it names the method s was opened by and, for an auth
// provider's, the provider.
func sessionRecord(action string, m access.Member, s access.Session, more map[string]any) governance.Record {
	if s.Provider != "" {
		return ssoRecord(action, m, s.Method, s.Provider, more)
	}
	r := authRecord(action, m, more)
	r.After.(map[string]any)["method"] = s.Method
	return r
}

// ssoRecord is the audit record of action, a sign-in or a failed one, of m
// through provider.
func ssoRecord(action string, m access.Member, method access.SignInMethod, provider string, more map[string]any) governance.Record {
	r := authRecord(action, m, more)
	after := r.After.(map[string]any)
	after["method"], after["provider"] = method, provider
	return r
}
