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
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// PasskeySignInStore is what signing in with a passkey needs.
type PasskeySignInStore interface {
	PasskeyReader
	CeremonyStore
	SourceThrottleStore
	AuthSettingsSharer
	sessionOpener
	// PasskeyByCredential returns the passkey whose credential identifier is
	// credential and the member who holds it; ErrNotFound when there is none.
	PasskeyByCredential(ctx context.Context, credential []byte) (access.Passkey, access.Member, error)
	// LockMember returns the member, locked until the unit of work ends, and
	// whether they hold a password; ErrNotFound when none has the identifier.
	LockMember(ctx context.Context, member access.MemberID) (access.Member, bool, error)
	// SavePasskeyUse stores what using p changed: its signature count,
	// whether it is backed up and when it was last used.
	SavePasskeyUse(ctx context.Context, p access.Passkey) error
}

// The refusals of a sign-in with a passkey.
var (
	// ErrPasskeyNotAccepted refuses a sign-in whose passkey proves nothing,
	// whatever the reason, with the code a wrong password gets.
	ErrPasskeyNotAccepted = apperrors.Unauthenticated("invalid_credentials", "the passkey could not be verified; start again")
	// errDeactivatedHolder refuses a passkey that proved who its member is,
	// and so may be told that they are deactivated.
	errDeactivatedHolder = apperrors.Forbidden("member_deactivated", "you are deactivated here; ask an instance admin to reactivate you")
)

// Why a sign-in with a passkey failed, as its audit entry records it while
// the caller is told only invalid_credentials; a member who is not active is
// recorded with their status instead.
const (
	reasonWrongPasskey  = "wrong_passkey"
	reasonPasskeyCopied = "passkey_copied"
)

// PasskeySignInDeps are what signing in with a passkey works with.
type PasskeySignInDeps struct {
	Tx    Transactor
	Store PasskeySignInStore
	// Settings say whether a passkey is a way in.
	Settings AuthSettingsReader
	WebAuthn WebAuthn
	Audit    AuditLog
	Clock    clock.Clock
	IDs      *id.Source
	// Random draws challenges and cookies; a session's is signed with Key.
	Random io.Reader
	Key    []byte
	Logger *slog.Logger
}

// BeginPasskeySignIn begins signing in with a passkey.
type BeginPasskeySignIn struct{ d PasskeySignInDeps }

// NewBeginPasskeySignIn returns the handler.
func NewBeginPasskeySignIn(d PasskeySignInDeps) *BeginPasskeySignIn { return &BeginPasskeySignIn{d: d} }

// Handle begins a ceremony the browser answers with any passkey its devices
// hold for the instance: who signs in is learned from the answer. The email
// the person typed, "" for none, is judged by its domain alone, so that
// nobody is asked for a passkey an enforced domain would refuse: the options
// never depend on who holds it.
func (h *BeginPasskeySignIn) Handle(ctx context.Context, email string) (PasskeyCeremony, error) {
	if err := h.d.WebAuthn.Available(); err != nil {
		return PasskeyCeremony{}, err
	}
	settings, err := h.d.Settings.AuthSettings(ctx)
	if err != nil {
		return PasskeyCeremony{}, err
	}
	if err = settings.PasskeyRefusal(email); err != nil {
		return PasskeyCeremony{}, err
	}
	return beginCeremony(ctx, h.d.Store, h.d.Clock, h.d.IDs, h.d.Random, access.CeremonySignIn, access.MemberID{}, h.d.WebAuthn.DiscoveryOptions)
}

// SignInWithPasskey opens a session for a member who proves who they are
// with a passkey alone.
type SignInWithPasskey struct{ d PasskeySignInDeps }

// NewSignInWithPasskey returns the handler.
func NewSignInWithPasskey(d PasskeySignInDeps) *SignInWithPasskey { return &SignInWithPasskey{d: d} }

// SignInWithPasskeyCommand is the answer of an authenticator to the ceremony
// the browser began.
type SignInWithPasskeyCommand struct {
	// Cookie is the ceremony cookie the browser sent, "" for none.
	Cookie     string
	Credential json.RawMessage
	// ClientIP and UserAgent describe the device signing in.
	ClientIP  netip.Addr
	UserAgent string
	RequestID string
}

// Handle signs in the member whose passkey answered, opening a fresh session
// and recording auth.signed_in with the method passkey. An answer that proves
// nothing is refused ErrPasskeyNotAccepted, whatever went wrong, and counts
// against the source alone, never an email: a signature cannot be guessed, so
// a lock would only let others keep the member out. Failures with a passkey
// the instance knows are audited for its member. Only once the passkey proved
// who its member is are they told why it does not sign them in: their domain
// is enforced, or they are deactivated.
func (h *SignInWithPasskey) Handle(ctx context.Context, cmd SignInWithPasskeyCommand) (SignInResult, error) {
	if err := h.d.WebAuthn.Available(); err != nil {
		return SignInResult{}, err
	}
	settings, err := h.d.Settings.AuthSettings(ctx)
	if err != nil {
		return SignInResult{}, err
	}
	if err = settings.PasskeyRefusal(""); err != nil {
		return SignInResult{}, err
	}
	reserved, err := h.d.Store.ReserveSourceAttempt(ctx, access.NewAttempt("", cmd.ClientIP, h.d.Clock.Now()))
	if err != nil {
		return SignInResult{}, err
	}
	if refusal := reserved.Refusal(); refusal != nil {
		return SignInResult{}, releaseAttempt(ctx, h.d.Tx, h.d.Store, reserved, refusal)
	}
	res, err := h.attempt(ctx, cmd, reserved)
	if e, ok := apperrors.From(err); err == nil || (ok && e.Code == ErrPasskeyNotAccepted.Code) {
		return res, err
	}
	// The answer proved right, or was never judged: no wrong attempt.
	return SignInResult{}, releaseAttempt(ctx, h.d.Tx, h.d.Store, reserved, err)
}

// attempt verifies the answer and opens the session of the member it proves.
// An answer without a ceremony, one that is late, sent before or from another
// browser, is refused only once its passkey is looked up: a replay is a
// failure its member's audit trail must show.
func (h *SignInWithPasskey) attempt(ctx context.Context, cmd SignInWithPasskeyCommand, reserved access.Reservation) (SignInResult, error) {
	ceremony, err := takeCeremony(ctx, h.d.Store, access.CeremonySignIn, access.MemberID{}, cmd.Cookie, h.d.Clock.Now())
	begun := err == nil
	if err != nil && !errors.Is(err, ErrNotFound) {
		return SignInResult{}, err
	}
	credential, err := h.d.WebAuthn.DiscoveredCredential(cmd.Credential)
	if errors.Is(err, ErrPasskeyRefused) {
		return SignInResult{}, ErrPasskeyNotAccepted.WithCause(err)
	}
	if err != nil {
		return SignInResult{}, err
	}
	passkey, member, err := h.d.Store.PasskeyByCredential(ctx, credential)
	if errors.Is(err, ErrNotFound) {
		return SignInResult{}, ErrPasskeyNotAccepted
	}
	if err != nil {
		return SignInResult{}, err
	}
	if !begun {
		return SignInResult{}, h.fail(ctx, cmd, member, passkey, reasonWrongPasskey, ErrPasskeyNotAccepted)
	}
	assertion, err := h.d.WebAuthn.VerifyAssertion(member, ceremony.Challenge, []access.Passkey{passkey}, cmd.Credential)
	if errors.Is(err, ErrPasskeyRefused) {
		return SignInResult{}, h.fail(ctx, cmd, member, passkey, reasonWrongPasskey, ErrPasskeyNotAccepted.WithCause(err))
	}
	if err != nil {
		return SignInResult{}, err
	}
	var (
		res    SignInResult
		reason string
	)
	err = h.d.Tx.Within(ctx, func(ctx context.Context) error {
		res, reason, err = h.open(ctx, cmd, member.ID, assertion, reserved)
		return err
	})
	if reason != "" {
		return SignInResult{}, h.fail(ctx, cmd, member, passkey, reason, err)
	}
	return res, err
}

// open opens the session of the member assertion proved, and takes back the
// source's failure, in the unit of work ctx carries; a refusal to audit comes
// with its reason. The answer was verified outside it, so the settings, the
// passkey or the member may have changed since: the settings are held and the
// member locked, and each is judged again.
func (h *SignInWithPasskey) open(ctx context.Context, cmd SignInWithPasskeyCommand, holder access.MemberID, assertion access.PasskeyAssertion,
	reserved access.Reservation,
) (SignInResult, string, error) {
	now := h.d.Clock.Now()
	settings, err := h.d.Store.ShareAuthSettings(ctx)
	if err != nil {
		return SignInResult{}, "", err
	}
	member, _, err := h.d.Store.LockMember(ctx, holder)
	if err != nil {
		return SignInResult{}, "", err
	}
	if err = settings.PasskeyRefusal(member.Email); err != nil {
		return SignInResult{}, "", err
	}
	used, err := usePasskey(ctx, h.d.Store, h.d.Logger, member.ID, assertion, now, cmd.RequestID)
	switch {
	case errors.Is(err, access.ErrPasskeyCopied):
		return SignInResult{}, reasonPasskeyCopied, ErrPasskeyNotAccepted.WithCause(err)
	case errors.Is(err, ErrPasskeyRefused):
		return SignInResult{}, "", ErrPasskeyNotAccepted.WithCause(err)
	case err != nil:
		return SignInResult{}, "", err
	case member.Status == access.MemberDeactivated:
		return SignInResult{}, string(member.Status), errDeactivatedHolder
	case member.Status != access.MemberActive:
		// Invited again after a deactivation: the invitation is their way in.
		return SignInResult{}, string(member.Status), ErrPasskeyNotAccepted
	}
	if err = h.d.Store.SavePasskeyUse(ctx, used); err != nil {
		return SignInResult{}, "", err
	}
	if err = h.d.Store.ReleaseAttempt(ctx, reserved); err != nil {
		return SignInResult{}, "", err
	}
	session, cookie := access.NewSession(id.New[access.Session](h.d.IDs), access.NewSessionInput{
		Member: member.ID, Method: access.SignInPasskey, ClientIP: cmd.ClientIP, UserAgent: cmd.UserAgent,
		Timeouts: settings.SessionTimeouts(), Now: now,
	}, h.d.Random, h.d.Key)
	if err = openSession(ctx, h.d.Store, session); err != nil {
		return SignInResult{}, "", err
	}
	return SignInResult{Caller: access.SessionCaller(session, member), Cookie: cookie}, "",
		recordAll(ctx, h.d.Audit, h.d.IDs, now, governance.Request{Actor: memberActor(member), ID: cmd.RequestID},
			authRecord("auth.signed_in", member, map[string]any{"method": access.SignInPasskey, "passkey_id": used.ID.String()}))
}

// fail records the failed sign-in of member with passkey and its true reason,
// and returns refusal, which the caller is told.
func (h *SignInWithPasskey) fail(ctx context.Context, cmd SignInWithPasskeyCommand, member access.Member, passkey access.Passkey, reason string,
	refusal error,
) error {
	if err := h.d.Tx.Within(ctx, func(ctx context.Context) error {
		return recordAll(ctx, h.d.Audit, h.d.IDs, h.d.Clock.Now(), governance.Request{Actor: memberActor(member), ID: cmd.RequestID},
			authRecord("auth.sign_in_failed", member, map[string]any{
				"method": access.SignInPasskey, "passkey_id": passkey.ID.String(), "reason": reason,
			}))
	}); err != nil {
		return err
	}
	return refusal
}

// usePasskey returns the passkey of member that assertion used, as its use at
// at leaves it, in the unit of work ctx carries, which holds the member
// locked. One removed since the assertion was verified is ErrPasskeyRefused,
// and one a copy of which may be in use access.ErrPasskeyCopied, which is
// logged.
func usePasskey(ctx context.Context, store PasskeyReader, logger *slog.Logger, member access.MemberID, assertion access.PasskeyAssertion,
	at time.Time, requestID string,
) (access.Passkey, error) {
	held, err := store.Passkeys(ctx, member)
	if err != nil {
		return access.Passkey{}, err
	}
	i := slices.IndexFunc(held, func(p access.Passkey) bool { return bytes.Equal(p.CredentialID, assertion.CredentialID) })
	if i < 0 {
		return access.Passkey{}, ErrPasskeyRefused
	}
	used, err := held[i].Used(assertion, at)
	if errors.Is(err, access.ErrPasskeyCopied) {
		logger.WarnContext(ctx, "passkey refused: its signature count did not grow, so a copy of it may be in use",
			"member_id", member.String(), "passkey_id", held[i].ID.String(), "stored_count", held[i].SignCount,
			"count", assertion.SignCount, "request_id", requestID)
	}
	return used, err
}
