package access

import (
	"context"
	"errors"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// PasskeyResetStore finds a member by email and removes their passkeys.
type PasskeyResetStore interface {
	// LockMemberByEmail returns the member whose email is email whatever
	// its case, locked until the unit of work ends; ErrNotFound when none.
	LockMemberByEmail(ctx context.Context, email string) (access.Member, error)
	PasskeyReader
	DeletePasskey(ctx context.Context, passkey access.PasskeyID) error
}

// ResetPasskeys removes every passkey of a member from the command line: what
// an operator does for somebody who lost theirs when no instance admin can
// sign in to do it.
type ResetPasskeys struct {
	tx    Transactor
	store PasskeyResetStore
	audit AuditLog
	clock clock.Clock
	ids   *id.Source
}

// NewResetPasskeys returns the handler.
func NewResetPasskeys(tx Transactor, store PasskeyResetStore, audit AuditLog, c clock.Clock, ids *id.Source) *ResetPasskeys {
	return &ResetPasskeys{tx: tx, store: store, audit: audit, clock: c, ids: ids}
}

// Handle removes every passkey of the member with email, whatever way in
// remains to them, recording one passkey.removed for each, in one unit of
// work, and returns how many there were. It asks nothing of the instance's
// public address: an instance that lost it can verify no passkey, and its
// members who hold one get in with a password only once it is removed.
func (h *ResetPasskeys) Handle(ctx context.Context, email string, req governance.Request) (int, error) {
	removed := 0
	err := h.tx.Within(ctx, func(ctx context.Context) error {
		m, err := h.store.LockMemberByEmail(ctx, email)
		if errors.Is(err, ErrNotFound) {
			return ErrNoMemberWithEmail
		}
		if err != nil {
			return err
		}
		held, err := h.store.Passkeys(ctx, m.ID)
		if err != nil {
			return err
		}
		records := make([]governance.Record, len(held))
		for i, p := range held {
			if err := h.store.DeletePasskey(ctx, p.ID); err != nil {
				return err
			}
			records[i] = governance.Record{Action: "passkey.removed", Entity: passkeyEntity(p), Before: passkeyValues(m, p)}
		}
		removed = len(held)
		return recordAll(ctx, h.audit, h.ids, h.clock.Now(), req, records...)
	})
	return removed, err
}
