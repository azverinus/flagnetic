package access

import (
	"context"
	"errors"
	"net/netip"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// sessionReauthenticator reads a member's sessions and records that one of
// them proved again who its member is.
type sessionReauthenticator interface {
	memberSessionReader
	// ReauthenticateSession records that session's member proved who they
	// are at, unless a later proof is recorded already or the session ended.
	ReauthenticateSession(ctx context.Context, session access.SessionID, at time.Time) error
}

// ReauthenticationStore is what re-authenticating with a password needs.
type ReauthenticationStore interface {
	passwordStore
	AuthSettingsSharer
	PasskeyReader
	// LockMemberPassword returns member with their password hash ("" for
	// none), locked until the unit of work ends; ErrNotFound when none.
	LockMemberPassword(ctx context.Context, member access.MemberID) (access.Member, string, error)
	sessionReauthenticator
}

// ErrWrongPassword refuses a re-authentication whose password is wrong, with
// the code a wrong sign-in gets, as a violation of the field that holds it.
// It is no 401: the caller is signed in and stays so.
var ErrWrongPassword = apperrors.Invalid("invalid_credentials", "the password is wrong",
	apperrors.Violation{Pointer: "/password", Code: "invalid_credentials", Detail: "the password is wrong"})

// ErrSecondFactorRequired refuses the password alone of a member who holds a
// passkey: whoever learned the password does not hold the passkey.
var ErrSecondFactorRequired = apperrors.Unauthenticated("second_factor_required",
	"you hold a passkey, so your password alone does not prove who you are: use the passkey")

// Reauthenticate lets a signed-in member prove again who they are with their
// password, which an operation needing a recent sign-in asks for.
type Reauthenticate struct {
	d ReauthenticateDeps
}

// ReauthenticateDeps are what re-authenticating with a password works with.
type ReauthenticateDeps struct {
	Tx    Transactor
	Store ReauthenticationStore
	// Settings say whether a password is a way in.
	Settings AuthSettingsReader
	Hasher   PasswordVerifier
	Audit    AuditLog
	Clock    clock.Clock
	IDs      *id.Source
}

// NewReauthenticate returns the handler.
func NewReauthenticate(d ReauthenticateDeps) *Reauthenticate { return &Reauthenticate{d: d} }

// ReauthenticateCommand is one attempt at re-authenticating with a password.
type ReauthenticateCommand struct {
	Caller   access.Caller
	Password secret.String
	// ClientIP is the source of the attempt, which a wrong password counts
	// against.
	ClientIP netip.Addr
	Request  governance.Request
}

// Handle records that the caller's session proved who its member is now, and
// auth.reauthenticated. No session is opened and no other session changes.
//
// A password that would not sign the member in does not re-authenticate them
// either: the settings refuse it as they refuse a sign-in, before anything is
// counted. Nor, unless passkeys are switched off, does the password of a
// member who holds a passkey, which is
// refused ErrSecondFactorRequired without being looked at, so the answer
// tells nothing of it. Any other is checked as a sign-in checks it, counting against the
// member's email and the source, so a session left open on a shared device
// cannot be used to guess the password: a right one takes the failure back, a
// wrong one is refused invalid_credentials and locks the email after the
// failures a sign-in locks it after, recording auth.locked_out.
func (h *Reauthenticate) Handle(ctx context.Context, cmd ReauthenticateCommand) error {
	if cmd.Caller.Member == nil || cmd.Caller.Session == nil {
		return access.ErrSessionRequired
	}
	member := *cmd.Caller.Member
	settings, err := h.d.Settings.AuthSettings(ctx)
	if err != nil {
		return err
	}
	if err = settings.PasswordRefusal(member.Email); err != nil {
		return err
	}
	if err = h.refusePasskeyHolder(ctx, settings, member); err != nil {
		return err
	}
	a, err := attemptPassword(ctx, h.d.Tx, h.d.Store, h.d.Hasher, access.NewAttempt(member.Email, cmd.ClientIP, h.d.Clock.Now()), cmd.Password)
	if err != nil {
		return err
	}
	if !a.right() {
		return h.wrong(ctx, cmd, member, a.reserved)
	}
	if err := h.d.Tx.Within(ctx, func(ctx context.Context) error { return h.apply(ctx, cmd, a) }); err != nil {
		// The password proved right, so whatever failed after was no wrong
		// guess.
		return releaseAttempt(ctx, h.d.Tx, h.d.Store, a.reserved, err)
	}
	return nil
}

// refusePasskeyHolder refuses the password alone of a member who would be asked
// for a passkey they hold after signing in with it under settings.
func (h *Reauthenticate) refusePasskeyHolder(ctx context.Context, settings access.AuthSettings, member access.Member) error {
	held, err := h.d.Store.Passkeys(ctx, member.ID)
	if err != nil {
		return err
	}
	if owed, _ := settings.OwedAfterPassword(member, len(held)); owed == access.PendingSecondFactor {
		return ErrSecondFactorRequired
	}
	return nil
}

// apply records the proof a gave, in the unit of work ctx carries. The
// password was verified outside any unit of work, so the settings, the
// password, the member, their passkeys or the session may have changed since:
// the settings are held and the member locked, and each is judged again.
func (h *Reauthenticate) apply(ctx context.Context, cmd ReauthenticateCommand, a passwordAttempt) error {
	now := h.d.Clock.Now()
	settings, err := h.d.Store.ShareAuthSettings(ctx)
	if err != nil {
		return err
	}
	member, stored, err := h.d.Store.LockMemberPassword(ctx, a.member.ID)
	if errors.Is(err, ErrNotFound) {
		return ErrWrongPassword
	}
	if err != nil {
		return err
	}
	if err = settings.PasswordRefusal(member.Email); err != nil {
		return err
	}
	if stored != a.hash || member.Status != access.MemberActive {
		return ErrWrongPassword
	}
	if err = h.refusePasskeyHolder(ctx, settings, member); err != nil {
		return err
	}
	if err = reauthenticateSession(ctx, h.d.Store, member, cmd.Caller.Session.ID, settings, now); err != nil {
		return err
	}
	if err = h.d.Store.ClearAttempt(ctx, a.reserved); err != nil {
		return err
	}
	return recordAll(ctx, h.d.Audit, h.d.IDs, now, cmd.Request, authRecord("auth.reauthenticated", member, nil))
}

// wrong keeps the failure reserved for a wrong password, records the lockout
// it starts, if any, and returns the refusal.
func (h *Reauthenticate) wrong(ctx context.Context, cmd ReauthenticateCommand, member access.Member, reserved access.Reservation) error {
	locked, locks := lockedOut(member, reserved)
	if !locks {
		return ErrWrongPassword
	}
	if err := h.d.Tx.Within(ctx, func(ctx context.Context) error {
		return recordAll(ctx, h.d.Audit, h.d.IDs, h.d.Clock.Now(), cmd.Request, locked)
	}); err != nil {
		return err
	}
	return ErrWrongPassword
}

// reauthenticateSession records that session, one of member's, proved at now
// who its member is, in the unit of work ctx carries, which holds the member
// locked. A session that ended meanwhile is refused session_expired: a proof
// revives nothing.
func reauthenticateSession(ctx context.Context, store sessionReauthenticator, member access.Member, session access.SessionID,
	settings access.AuthSettings, now time.Time,
) error {
	if err := checkSessionStands(ctx, store, member, session, settings, now); err != nil {
		return err
	}
	return store.ReauthenticateSession(ctx, session, now)
}

// memberSessionReader reads the sessions of a member.
type memberSessionReader interface {
	MemberSessions(ctx context.Context, member access.MemberID) ([]access.Session, error)
}

// checkSessionStands refuses session_expired when session, which authenticated
// the request, is no live session of member any more, whom the unit of work
// holds locked. What ends a member's sessions with their other credentials
// holds the member meanwhile: a request of such a session that waited for it
// would otherwise open a new way in right after every one was ended.
func checkSessionStands(ctx context.Context, store memberSessionReader, member access.Member, session access.SessionID,
	settings access.AuthSettings, now time.Time,
) error {
	sessions, err := store.MemberSessions(ctx, member.ID)
	if err != nil {
		return err
	}
	for _, s := range access.LiveSessions(sessions, member, now, settings.SessionTimeouts()) {
		if s.ID == session {
			return nil
		}
	}
	return access.ErrSessionExpired
}
