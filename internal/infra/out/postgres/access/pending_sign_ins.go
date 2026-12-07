package access

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// pendingSignInColumns are the columns scanPendingSignIn reads, prefixed by
// the pending_sign_ins table's alias p.
const pendingSignInColumns = `p.id, p.member_id, p.purpose, p.source, p.cookie_hash, p.failures, p.created_at, p.expires_at`

// scanPendingSignIn returns a scan target of pendingSignInColumns and the
// pending sign-in it fills.
func scanPendingSignIn() ([]any, func() access.PendingSignIn) {
	var (
		p                 access.PendingSignIn
		pendingID, holder [16]byte
		purpose, source   string
		cookie            []byte
	)
	dest := []any{&pendingID, &holder, &purpose, &source, &cookie, &p.Failures, &p.CreatedAt, &p.ExpiresAt}
	return dest, func() access.PendingSignIn {
		p.ID, p.Member = id.FromBytes[access.PendingSignIn](pendingID), id.FromBytes[access.Member](holder)
		p.Purpose, p.Source = access.PendingPurpose(purpose), access.PendingSource(source)
		p.CookieHash = access.PendingCookieHash(cookie)
		return p
	}
}

// CreatePendingSignIn stores p.
func (s *Store) CreatePendingSignIn(ctx context.Context, p access.PendingSignIn) error {
	if _, err := s.db(ctx).Exec(ctx, `
		INSERT INTO pending_sign_ins (id, member_id, purpose, source, cookie_hash, failures, created_at, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
		p.ID.Bytes(), p.Member.Bytes(), string(p.Purpose), string(p.Source), p.CookieHash[:], p.Failures, p.CreatedAt, p.ExpiresAt); err != nil {
		return fmt.Errorf("storing a pending sign-in: %w", err)
	}
	return nil
}

// PendingSignIn returns the pending sign-in for purpose that the cookie
// hashing to cookie binds to a browser, and its member; ErrNotFound when
// there is none.
func (s *Store) PendingSignIn(ctx context.Context, purpose access.PendingPurpose, cookie access.PendingCookieHash,
) (access.PendingSignIn, access.Member, error) {
	pendingDest, pending := scanPendingSignIn()
	memberDest, member := scanMember()
	err := s.db(ctx).QueryRow(ctx, `
		SELECT `+pendingSignInColumns+`, `+memberColumns+`
		FROM pending_sign_ins p JOIN members m ON m.id = p.member_id
		WHERE p.cookie_hash = $1 AND p.purpose = $2`, cookie[:], string(purpose)).Scan(append(pendingDest, memberDest...)...)
	if errors.Is(err, pgx.ErrNoRows) {
		return access.PendingSignIn{}, access.Member{}, appaccess.ErrNotFound
	}
	if err != nil {
		return access.PendingSignIn{}, access.Member{}, fmt.Errorf("reading a pending sign-in: %w", err)
	}
	return pending(), member(), nil
}

// FailPendingSignIn counts one more wrong answer to pending; one finished
// meanwhile is left alone.
func (s *Store) FailPendingSignIn(ctx context.Context, pending access.PendingSignInID) error {
	if _, err := s.db(ctx).Exec(ctx, `UPDATE pending_sign_ins SET failures = failures + 1 WHERE id = $1`, pending.Bytes()); err != nil {
		return fmt.Errorf("counting a wrong answer to a pending sign-in: %w", err)
	}
	return nil
}

// TakePendingSignIn deletes and returns pending; ErrNotFound when there is
// none. One statement, so of two answers sent at once only one finds it.
func (s *Store) TakePendingSignIn(ctx context.Context, pending access.PendingSignInID) (access.PendingSignIn, error) {
	dest, taken := scanPendingSignIn()
	err := s.db(ctx).QueryRow(ctx, `DELETE FROM pending_sign_ins p WHERE p.id = $1 RETURNING `+pendingSignInColumns, pending.Bytes()).Scan(dest...)
	if errors.Is(err, pgx.ErrNoRows) {
		return access.PendingSignIn{}, appaccess.ErrNotFound
	}
	if err != nil {
		return access.PendingSignIn{}, fmt.Errorf("taking a pending sign-in: %w", err)
	}
	return taken(), nil
}

// endPendingSignIns deletes the pending sign-ins of member, whose password
// changed.
func (s *Store) endPendingSignIns(ctx context.Context, member access.MemberID) error {
	if _, err := s.db(ctx).Exec(ctx, `DELETE FROM pending_sign_ins WHERE member_id = $1`, member.Bytes()); err != nil {
		return fmt.Errorf("ending the pending sign-ins of a member: %w", err)
	}
	return nil
}

// PurgePendingSignIns deletes at most limit pending sign-ins that expired at
// or before expiredBy.
func (s *Store) PurgePendingSignIns(ctx context.Context, expiredBy time.Time, limit int) (int, error) {
	tag, err := s.db(ctx).Exec(ctx, `
		DELETE FROM pending_sign_ins WHERE id IN (SELECT id FROM pending_sign_ins WHERE expires_at <= $1 LIMIT $2)`, expiredBy, limit)
	if err != nil {
		return 0, fmt.Errorf("purging pending sign-ins: %w", err)
	}
	return int(tag.RowsAffected()), nil
}
