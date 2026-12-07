package access

import (
	"context"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// IdentityDirectory is what the access context asks of the identity context
// about the identities members hold.
type IdentityDirectory interface {
	// MemberIdentities returns the identities member holds, whether or not
	// their auth provider is enabled, each judged with the experimental
	// features on on.
	MemberIdentities(ctx context.Context, member access.MemberID, on access.FeaturesOn) ([]access.IdentityMethod, error)
}

// WaysInStore is what telling a member's ways in needs of the stored
// members.
type WaysInStore interface {
	// LockMember returns the member, locked until the unit of work ends, and
	// whether they hold a password; ErrNotFound when none has the identifier.
	LockMember(ctx context.Context, member access.MemberID) (access.Member, bool, error)
	// PasswordSetAt returns when the member set the password they hold, nil
	// when they hold none.
	PasswordSetAt(ctx context.Context, member access.MemberID) (*time.Time, error)
	PasskeyReader
}

// WaysIn tells the ways a member holds to sign in. Every change that could
// remove one asks it under the member's lock, so two changes made at once
// each see the other's outcome and cannot together leave a member without.
type WaysIn struct {
	store      WaysInStore
	identities IdentityDirectory
	settings   AuthSettingsReader
	passkeys   PasskeyAvailability
}

// NewWaysIn returns the service; settings tell which ways in local login,
// passkey sign-in and enforcement leave usable, and passkeys whether the
// instance can verify one at all.
func NewWaysIn(store WaysInStore, identities IdentityDirectory, settings AuthSettingsReader, passkeys PasskeyAvailability) *WaysIn {
	return &WaysIn{store: store, identities: identities, settings: settings, passkeys: passkeys}
}

// Lock locks the member until the unit of work ends and returns them;
// ErrNotFound when none has the identifier.
func (w *WaysIn) Lock(ctx context.Context, member access.MemberID) (access.Member, error) {
	m, _, err := w.store.LockMember(ctx, member)
	return m, err
}

// PasswordSetAt returns when the member set the password they hold, nil when
// they hold none.
func (w *WaysIn) PasswordSetAt(ctx context.Context, member access.MemberID) (*time.Time, error) {
	return w.store.PasswordSetAt(ctx, member)
}

// Methods returns the ways m holds to sign in, judged under the auth
// settings in force for their email.
func (w *WaysIn) Methods(ctx context.Context, m access.Member) (access.AuthMethods, error) {
	settings, err := w.settings.AuthSettings(ctx)
	if err != nil {
		return access.AuthMethods{}, err
	}
	return w.methodsUnder(ctx, m, settings)
}

// methodsUnder returns the ways m holds to sign in, judged under settings.
func (w *WaysIn) methodsUnder(ctx context.Context, m access.Member, settings access.AuthSettings) (access.AuthMethods, error) {
	setAt, err := w.store.PasswordSetAt(ctx, m.ID)
	if err != nil {
		return access.AuthMethods{}, err
	}
	identities, err := w.identities.MemberIdentities(ctx, m.ID, settings.Features)
	if err != nil {
		return access.AuthMethods{}, err
	}
	held, err := w.store.Passkeys(ctx, m.ID)
	if err != nil {
		return access.AuthMethods{}, err
	}
	return w.judge(m, setAt, identities, len(held), settings), nil
}

// judge returns the ways in m holds, judged under settings: a password set at
// setAt, nil for none, identities, judged with the settings' features already,
// and passkeys of them.
func (w *WaysIn) judge(m access.Member, setAt *time.Time, identities []access.IdentityMethod, passkeys int, settings access.AuthSettings) access.AuthMethods {
	methods := access.AuthMethods{Status: m.Status, PasswordSetAt: setAt, Identities: identities}
	if w.passkeys.Available() == nil {
		methods.Passkeys = passkeys
		return methods.UnderSettings(settings, m.Email)
	}
	// Passkeys stay stored when the instance loses the address they are bound
	// to, and sign nobody in until it has one again, nor does a password that
	// a passkey must confirm.
	methods = methods.UnderSettings(settings, m.Email)
	if _, owed := settings.OwedAfterPassword(m, passkeys); owed {
		methods.PasswordRefused = true
	}
	return methods
}

// keptUnder reports whether caller could sign in under settings: what whoever
// closes a way in is asked, so that they do not lock themself out.
func (w *WaysIn) keptUnder(ctx context.Context, caller access.Caller, settings access.AuthSettings) (bool, error) {
	if caller.Member == nil {
		return false, nil
	}
	methods, err := w.methodsUnder(ctx, *caller.Member, settings)
	return err == nil && methods.HoldsUsableWayIn(), err
}

// EnsureWayIn refuses, with ErrLastAuthMethod, removing the password
// (withoutPassword) and unlinking the identity withoutIdentity ("" for none)
// when no other usable way in of m would remain.
func (w *WaysIn) EnsureWayIn(ctx context.Context, m access.Member, withoutPassword bool, withoutIdentity string) error {
	methods, err := w.Methods(ctx, m)
	if err != nil {
		return err
	}
	if !methods.KeepsWayIn(withoutPassword, withoutIdentity) {
		return access.ErrLastAuthMethod
	}
	return nil
}

// PasswordRemovalStore is what removing a password needs.
type PasswordRemovalStore interface {
	WaysInStore
	ClearPasswordHash(ctx context.Context, member access.MemberID, at time.Time) error
	ConsumeInvitations(ctx context.Context, member access.MemberID, at time.Time) (int, error)
	ConsumePasswordResets(ctx context.Context, member access.MemberID, at time.Time) (int, error)
}

// RemoveMyPassword lets a signed-in member drop their password.
type RemoveMyPassword struct {
	tx    Transactor
	store PasswordRemovalStore
	ways  *WaysIn
	audit AuditLog
	clock clock.Clock
	ids   *id.Source
}

// NewRemoveMyPassword returns the handler.
func NewRemoveMyPassword(tx Transactor, store PasswordRemovalStore, ways *WaysIn, audit AuditLog, c clock.Clock, ids *id.Source) *RemoveMyPassword {
	return &RemoveMyPassword{tx: tx, store: store, ways: ways, audit: audit, clock: c, ids: ids}
}

// RemoveMyPasswordCommand is one removal.
type RemoveMyPasswordCommand struct {
	Caller  access.Caller
	Request governance.Request
}

// Handle removes the caller's password, ends their open invitations and
// password resets so no old link sets one again, and records
// password.removed, in one unit of work. It is refused ErrLastAuthMethod when
// neither a usable passkey nor an identity at an enabled auth provider that
// enforcement allows remains, even while local login or enforcement refuses the password: unlock makes it
// a way in again. A member who holds no password changes nothing. Only a
// session removes a password, so a leaked token cannot lock its owner out of
// signing in with it.
func (h *RemoveMyPassword) Handle(ctx context.Context, cmd RemoveMyPasswordCommand) error {
	if cmd.Caller.Member == nil || cmd.Caller.Session == nil {
		return access.ErrSessionRequired
	}
	return h.tx.Within(ctx, func(ctx context.Context) error {
		m, holdsPassword, err := h.store.LockMember(ctx, cmd.Caller.Member.ID)
		if err != nil {
			return err
		}
		if !holdsPassword {
			return nil
		}
		if err = h.ways.EnsureWayIn(ctx, m, true, ""); err != nil {
			return err
		}
		now := h.clock.Now()
		if err = h.store.ClearPasswordHash(ctx, m.ID, now); err != nil {
			return err
		}
		if _, err = h.store.ConsumeInvitations(ctx, m.ID, now); err != nil {
			return err
		}
		if _, err = h.store.ConsumePasswordResets(ctx, m.ID, now); err != nil {
			return err
		}
		return recordAll(ctx, h.audit, h.ids, now, cmd.Request, governance.Record{
			Action: "password.removed", Entity: memberEntity(m), After: map[string]any{"email": m.Email},
		})
	})
}
