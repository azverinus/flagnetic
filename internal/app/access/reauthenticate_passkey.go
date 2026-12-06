package access

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/netip"
	"slices"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// PasskeyReauthenticationStore is what re-authenticating with a passkey
// needs.
type PasskeyReauthenticationStore interface {
	PasskeyReader
	CeremonyStore
	SourceThrottleStore
	AuthSettingsSharer
	sessionReauthenticator
	// LockMember returns the member, locked until the unit of work ends, and
	// whether they hold a password; ErrNotFound when none has the identifier.
	LockMember(ctx context.Context, member access.MemberID) (access.Member, bool, error)
	// SavePasskeyUse stores what using p changed: its signature count,
	// whether it is backed up and when it was last used.
	SavePasskeyUse(ctx context.Context, p access.Passkey) error
}

// ErrWrongPasskey refuses a re-authentication whose passkey proves nothing,
// with the code a wrong sign-in gets, as a violation of the field that holds
// it. Like ErrWrongPassword it is no 401: the caller is signed in and stays
// so.
var ErrWrongPasskey = apperrors.Invalid("invalid_credentials", "the passkey could not be verified; start again",
	apperrors.Violation{Pointer: "/credential", Code: "invalid_credentials", Detail: "the passkey could not be verified; start again"})

// ErrNoPasskey refuses asking for a passkey of a member who holds none.
var ErrNoPasskey = apperrors.Conflict("no_passkey", "you hold no passkey; re-authenticate with your password or through your auth provider")

// PasskeyReauthenticationDeps are what re-authenticating with a passkey works
// with.
type PasskeyReauthenticationDeps struct {
	Tx    Transactor
	Store PasskeyReauthenticationStore
	// Settings say whether the member's email is enforced to an auth
	// provider.
	Settings AuthSettingsReader
	WebAuthn WebAuthn
	Audit    AuditLog
	Clock    clock.Clock
	IDs      *id.Source
	Random   io.Reader
	Logger   *slog.Logger
}

// passkeyRefusal returns why a passkey does not vouch for email: the domain
// is enforced to an auth provider, which alone does.
func passkeyRefusal(settings access.AuthSettings, email string) error {
	if d, ok := settings.EnforcedFor(email); ok {
		return access.SSORequired(d.Provider)
	}
	return nil
}

// BeginPasskeyReauthentication begins re-authenticating the caller with a
// passkey.
type BeginPasskeyReauthentication struct{ d PasskeyReauthenticationDeps }

// NewBeginPasskeyReauthentication returns the handler.
func NewBeginPasskeyReauthentication(d PasskeyReauthenticationDeps) *BeginPasskeyReauthentication {
	return &BeginPasskeyReauthentication{d: d}
}

// Handle begins a ceremony the caller's browser answers with one of their
// passkeys. A caller who holds none is refused ErrNoPasskey, and one whose
// email domain is enforced sso_required.
func (h *BeginPasskeyReauthentication) Handle(ctx context.Context, caller access.Caller) (PasskeyCeremony, error) {
	if caller.Member == nil || caller.Session == nil {
		return PasskeyCeremony{}, access.ErrSessionRequired
	}
	if err := h.d.WebAuthn.Available(); err != nil {
		return PasskeyCeremony{}, err
	}
	settings, err := h.d.Settings.AuthSettings(ctx)
	if err != nil {
		return PasskeyCeremony{}, err
	}
	if err := passkeyRefusal(settings, caller.Member.Email); err != nil {
		return PasskeyCeremony{}, err
	}
	held, err := h.d.Store.Passkeys(ctx, caller.Member.ID)
	if err != nil {
		return PasskeyCeremony{}, err
	}
	if len(held) == 0 {
		return PasskeyCeremony{}, ErrNoPasskey
	}
	return beginCeremony(ctx, h.d.Store, h.d.Clock, h.d.IDs, h.d.Random, access.CeremonyReauthenticate, caller.Member.ID,
		func(challenge []byte) (json.RawMessage, error) {
			return h.d.WebAuthn.RequestOptions(*caller.Member, challenge, held)
		})
}

// ReauthenticateWithPasskey lets a signed-in member prove again who they are
// with one of their passkeys.
type ReauthenticateWithPasskey struct{ d PasskeyReauthenticationDeps }

// NewReauthenticateWithPasskey returns the handler.
func NewReauthenticateWithPasskey(d PasskeyReauthenticationDeps) *ReauthenticateWithPasskey {
	return &ReauthenticateWithPasskey{d: d}
}

// ReauthenticateWithPasskeyCommand is the answer of an authenticator to the
// ceremony the caller's browser began.
type ReauthenticateWithPasskeyCommand struct {
	Caller access.Caller
	// Cookie is the ceremony cookie the browser sent, "" for none.
	Cookie     string
	Credential json.RawMessage
	// ClientIP is the source of the attempt, which a wrong answer counts
	// against.
	ClientIP netip.Addr
	Request  governance.Request
}

// Handle records that the caller's session proved who its member is now, and
// auth.reauthenticated with the method passkey. No session is opened and no
// other session changes.
//
// An answer that proves nothing is refused ErrWrongPasskey and counts against
// the source alone, never the email: a signature cannot be guessed, so a lock
// would only let others keep the member out.
func (h *ReauthenticateWithPasskey) Handle(ctx context.Context, cmd ReauthenticateWithPasskeyCommand) error {
	if cmd.Caller.Member == nil || cmd.Caller.Session == nil {
		return access.ErrSessionRequired
	}
	if err := h.d.WebAuthn.Available(); err != nil {
		return err
	}
	settings, err := h.d.Settings.AuthSettings(ctx)
	if err != nil {
		return err
	}
	if err = passkeyRefusal(settings, cmd.Caller.Member.Email); err != nil {
		return err
	}
	reserved, err := h.d.Store.ReserveSourceAttempt(ctx, access.NewAttempt("", cmd.ClientIP, h.d.Clock.Now()))
	if err != nil {
		return err
	}
	if refusal := reserved.Refusal(); refusal != nil {
		return releaseAttempt(ctx, h.d.Tx, h.d.Store, reserved, refusal)
	}
	err = h.attempt(ctx, cmd)
	if e, ok := apperrors.From(err); ok && e.Code == ErrWrongPasskey.Code {
		return err
	}
	// The answer proved right, or was never judged: no wrong attempt.
	return releaseAttempt(ctx, h.d.Tx, h.d.Store, reserved, err)
}

// attempt verifies the answer and records the proof it gives.
func (h *ReauthenticateWithPasskey) attempt(ctx context.Context, cmd ReauthenticateWithPasskeyCommand) error {
	member := *cmd.Caller.Member
	ceremony, err := takeCeremony(ctx, h.d.Store, access.CeremonyReauthenticate, member.ID, cmd.Cookie, h.d.Clock.Now())
	if errors.Is(err, ErrNotFound) {
		return ErrWrongPasskey
	}
	if err != nil {
		return err
	}
	held, err := h.d.Store.Passkeys(ctx, member.ID)
	if err != nil {
		return err
	}
	assertion, err := h.d.WebAuthn.VerifyAssertion(member, ceremony.Challenge, held, cmd.Credential)
	if errors.Is(err, ErrPasskeyRefused) {
		return ErrWrongPasskey.WithCause(err)
	}
	if err != nil {
		return err
	}
	return h.d.Tx.Within(ctx, func(ctx context.Context) error { return h.apply(ctx, cmd, assertion) })
}

// apply records the proof assertion gave, in the unit of work ctx carries.
// The answer was verified outside it, so the settings, the passkey, the
// member or the session may have changed since: the settings are held and
// the member locked, and each is judged again.
func (h *ReauthenticateWithPasskey) apply(ctx context.Context, cmd ReauthenticateWithPasskeyCommand, assertion access.PasskeyAssertion) error {
	now := h.d.Clock.Now()
	settings, err := h.d.Store.ShareAuthSettings(ctx)
	if err != nil {
		return err
	}
	member, _, err := h.d.Store.LockMember(ctx, cmd.Caller.Member.ID)
	if err != nil {
		return err
	}
	if err = passkeyRefusal(settings, member.Email); err != nil {
		return err
	}
	held, err := h.d.Store.Passkeys(ctx, member.ID)
	if err != nil {
		return err
	}
	i := slices.IndexFunc(held, func(p access.Passkey) bool { return bytes.Equal(p.CredentialID, assertion.CredentialID) })
	if i < 0 {
		return ErrWrongPasskey
	}
	used, err := held[i].Used(assertion, now)
	if errors.Is(err, access.ErrPasskeyCopied) {
		h.d.Logger.WarnContext(ctx, "passkey refused: its signature count did not grow, so a copy of it may be in use",
			"member_id", member.ID.String(), "passkey_id", held[i].ID.String(), "stored_count", held[i].SignCount,
			"count", assertion.SignCount, "request_id", cmd.Request.ID)
		return ErrWrongPasskey.WithCause(err)
	}
	if err != nil {
		return err
	}
	if err = reauthenticateSession(ctx, h.d.Store, member, cmd.Caller.Session.ID, settings, now); err != nil {
		return err
	}
	if err = h.d.Store.SavePasskeyUse(ctx, used); err != nil {
		return err
	}
	return recordAll(ctx, h.d.Audit, h.d.IDs, now, cmd.Request, authRecord("auth.reauthenticated", member, map[string]any{
		"method": access.SignInPasskey, "passkey_id": used.ID.String(),
	}))
}
