package access

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// Passkeys returns the passkeys member holds, the oldest first.
func (s *Store) Passkeys(ctx context.Context, member access.MemberID) ([]access.Passkey, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT id, member_id, credential_id, public_key, sign_count, transports, aaguid, backup_eligible, backed_up, name, created_at, last_used_at
		FROM passkeys WHERE member_id = $1 ORDER BY created_at, id`, member.Bytes())
	if err != nil {
		return nil, fmt.Errorf("reading a member's passkeys: %w", err)
	}
	passkeys, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (access.Passkey, error) {
		var (
			p                 access.Passkey
			passkeyID, holder [16]byte
		)
		scanErr := row.Scan(&passkeyID, &holder, &p.CredentialID, &p.PublicKey, &p.SignCount, &p.Transports, &p.AAGUID,
			&p.BackupEligible, &p.BackedUp, &p.Name, &p.CreatedAt, &p.LastUsedAt)
		p.ID, p.Member = id.FromBytes[access.Passkey](passkeyID), id.FromBytes[access.Member](holder)
		return p, scanErr
	})
	if err != nil {
		return nil, fmt.Errorf("reading a member's passkeys: %w", err)
	}
	return passkeys, nil
}

// CreatePasskey stores p; ErrPasskeyRegistered when its credential is stored
// already, whoever holds it.
func (s *Store) CreatePasskey(ctx context.Context, p access.Passkey) error {
	transports := p.Transports
	if transports == nil {
		transports = []string{}
	}
	_, err := s.db(ctx).Exec(ctx, `
		INSERT INTO passkeys (id, member_id, credential_id, public_key, sign_count, transports, aaguid, backup_eligible, backed_up, name, created_at, last_used_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
		p.ID.Bytes(), p.Member.Bytes(), p.CredentialID, p.PublicKey, p.SignCount, transports, p.AAGUID,
		p.BackupEligible, p.BackedUp, p.Name, p.CreatedAt, p.LastUsedAt)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "passkeys_credential_id_key" {
		return appaccess.ErrPasskeyRegistered.WithCause(err)
	}
	if err != nil {
		return fmt.Errorf("storing a passkey: %w", err)
	}
	return nil
}

// RenamePasskey gives passkey the name.
func (s *Store) RenamePasskey(ctx context.Context, passkey access.PasskeyID, name string) error {
	if _, err := s.db(ctx).Exec(ctx, `UPDATE passkeys SET name = $2 WHERE id = $1`, passkey.Bytes(), name); err != nil {
		return fmt.Errorf("renaming a passkey: %w", err)
	}
	return nil
}

// SavePasskeyUse stores what using p changed: its signature count, whether it
// is backed up and when it was last used.
func (s *Store) SavePasskeyUse(ctx context.Context, p access.Passkey) error {
	if _, err := s.db(ctx).Exec(ctx, `UPDATE passkeys SET sign_count = $2, backed_up = $3, last_used_at = $4 WHERE id = $1`,
		p.ID.Bytes(), p.SignCount, p.BackedUp, p.LastUsedAt); err != nil {
		return fmt.Errorf("recording a passkey's use: %w", err)
	}
	return nil
}

// DeletePasskey deletes passkey.
func (s *Store) DeletePasskey(ctx context.Context, passkey access.PasskeyID) error {
	if _, err := s.db(ctx).Exec(ctx, `DELETE FROM passkeys WHERE id = $1`, passkey.Bytes()); err != nil {
		return fmt.Errorf("deleting a passkey: %w", err)
	}
	return nil
}

// CreateCeremony stores c.
func (s *Store) CreateCeremony(ctx context.Context, c access.Ceremony) error {
	if _, err := s.db(ctx).Exec(ctx, `
		INSERT INTO webauthn_ceremonies (id, challenge, purpose, member_id, cookie_hash, created_at, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		c.ID.Bytes(), c.Challenge, string(c.Purpose), c.Member.Bytes(), c.CookieHash[:], c.CreatedAt, c.ExpiresAt); err != nil {
		return fmt.Errorf("storing a ceremony: %w", err)
	}
	return nil
}

// TakeCeremony deletes and returns the ceremony of member for purpose that
// the cookie hashing to cookie binds to a browser and that has not expired at
// at; ErrNotFound when there is none. One statement, so of two answers to one
// challenge sent at once only one finds it.
func (s *Store) TakeCeremony(ctx context.Context, purpose access.CeremonyPurpose, member access.MemberID, cookie access.CeremonyCookieHash,
	at time.Time,
) (access.Ceremony, error) {
	c := access.Ceremony{Purpose: purpose, Member: member, CookieHash: cookie}
	var ceremonyID [16]byte
	err := s.db(ctx).QueryRow(ctx, `
		DELETE FROM webauthn_ceremonies WHERE cookie_hash = $1 AND purpose = $2 AND member_id = $3 AND expires_at > $4
		RETURNING id, challenge, created_at, expires_at`,
		cookie[:], string(purpose), member.Bytes(), at).Scan(&ceremonyID, &c.Challenge, &c.CreatedAt, &c.ExpiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return access.Ceremony{}, appaccess.ErrNotFound
	}
	if err != nil {
		return access.Ceremony{}, fmt.Errorf("taking a ceremony: %w", err)
	}
	c.ID = id.FromBytes[access.Ceremony](ceremonyID)
	return c, nil
}

// PurgeCeremonies deletes at most limit ceremonies that expired at or before
// expiredBy.
func (s *Store) PurgeCeremonies(ctx context.Context, expiredBy time.Time, limit int) (int, error) {
	tag, err := s.db(ctx).Exec(ctx, `
		DELETE FROM webauthn_ceremonies WHERE id IN (SELECT id FROM webauthn_ceremonies WHERE expires_at <= $1 LIMIT $2)`, expiredBy, limit)
	if err != nil {
		return 0, fmt.Errorf("purging ceremonies: %w", err)
	}
	return int(tag.RowsAffected()), nil
}
