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

// passkeyColumns are the columns scanPasskey reads, prefixed by the passkeys
// table's alias p.
const passkeyColumns = `p.id, p.member_id, p.credential_id, p.public_key, p.sign_count, p.transports, p.aaguid, ` + //nolint:gosec // column names, not a credential
	`p.backup_eligible, p.backed_up, p.name, p.created_at, p.last_used_at`

// scanPasskey returns a scan target of passkeyColumns and the passkey it
// fills.
func scanPasskey() ([]any, func() access.Passkey) {
	var (
		p                 access.Passkey
		passkeyID, holder [16]byte
	)
	dest := []any{
		&passkeyID, &holder, &p.CredentialID, &p.PublicKey, &p.SignCount, &p.Transports, &p.AAGUID,
		&p.BackupEligible, &p.BackedUp, &p.Name, &p.CreatedAt, &p.LastUsedAt,
	}
	return dest, func() access.Passkey {
		p.ID, p.Member = id.FromBytes[access.Passkey](passkeyID), id.FromBytes[access.Member](holder)
		return p
	}
}

// PasskeyByCredential returns the passkey whose credential identifier is
// credential and the member who holds it; ErrNotFound when there is none.
func (s *Store) PasskeyByCredential(ctx context.Context, credential []byte) (access.Passkey, access.Member, error) {
	passkeyDest, passkey := scanPasskey()
	memberDest, member := scanMember()
	err := s.db(ctx).QueryRow(ctx, `
		SELECT `+passkeyColumns+`, `+memberColumns+`
		FROM passkeys p JOIN members m ON m.id = p.member_id
		WHERE p.credential_id = $1`, credential).Scan(append(passkeyDest, memberDest...)...)
	if errors.Is(err, pgx.ErrNoRows) {
		return access.Passkey{}, access.Member{}, appaccess.ErrNotFound
	}
	if err != nil {
		return access.Passkey{}, access.Member{}, fmt.Errorf("reading a passkey by its credential: %w", err)
	}
	return passkey(), member(), nil
}

// PasskeyHolders returns every member who holds a passkey, whatever their
// status, with how many they hold and when they set their password.
func (s *Store) PasskeyHolders(ctx context.Context) ([]appaccess.FeatureUser, error) {
	return s.featureUsers(ctx, `WHERE p.held > 0`)
}

// FeatureUsers returns the members named, whatever their status, with how many
// passkeys they hold and when they set their password.
func (s *Store) FeatureUsers(ctx context.Context, members []access.MemberID) ([]appaccess.FeatureUser, error) {
	asked := make([][16]byte, len(members))
	for i, m := range members {
		asked[i] = m.Bytes()
	}
	return s.featureUsers(ctx, `WHERE m.id = ANY($1::uuid[])`, asked)
}

func (s *Store) featureUsers(ctx context.Context, where string, args ...any) ([]appaccess.FeatureUser, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT `+memberColumns+`, m.password_set_at, COALESCE(p.held, 0)
		FROM members m LEFT JOIN (SELECT member_id, count(*) AS held FROM passkeys GROUP BY member_id) p ON p.member_id = m.id `+where, args...)
	if err != nil {
		return nil, fmt.Errorf("listing the members who use an experimental feature: %w", err)
	}
	out, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (appaccess.FeatureUser, error) {
		var h appaccess.FeatureUser
		dest, member := scanMember()
		scanErr := row.Scan(append(dest, &h.PasswordSetAt, &h.Passkeys)...)
		h.Member = member()
		return h, scanErr
	})
	if err != nil {
		return nil, fmt.Errorf("reading the members who use an experimental feature: %w", err)
	}
	return out, nil
}

// Passkeys returns the passkeys member holds, the oldest first.
func (s *Store) Passkeys(ctx context.Context, member access.MemberID) ([]access.Passkey, error) {
	rows, err := s.db(ctx).Query(ctx, `SELECT `+passkeyColumns+` FROM passkeys p WHERE p.member_id = $1 ORDER BY p.created_at, p.id`, member.Bytes())
	if err != nil {
		return nil, fmt.Errorf("reading a member's passkeys: %w", err)
	}
	passkeys, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (access.Passkey, error) {
		dest, passkey := scanPasskey()
		scanErr := row.Scan(dest...)
		return passkey(), scanErr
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

// ceremonyMember is whose ceremony one is, as stored: null while who answers
// is not known.
func ceremonyMember(member access.MemberID) *[16]byte {
	if member.IsZero() {
		return nil
	}
	b := member.Bytes()
	return &b
}

// CreateCeremony stores c.
func (s *Store) CreateCeremony(ctx context.Context, c access.Ceremony) error {
	if _, err := s.db(ctx).Exec(ctx, `
		INSERT INTO webauthn_ceremonies (id, challenge, purpose, member_id, cookie_hash, created_at, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		c.ID.Bytes(), c.Challenge, string(c.Purpose), ceremonyMember(c.Member), c.CookieHash[:], c.CreatedAt, c.ExpiresAt); err != nil {
		return fmt.Errorf("storing a ceremony: %w", err)
	}
	return nil
}

// TakeCeremony deletes and returns the ceremony of member, zero for one begun
// before its member was known, for purpose that
// the cookie hashing to cookie binds to a browser and that has not expired at
// at; ErrNotFound when there is none. One statement, so of two answers to one
// challenge sent at once only one finds it.
func (s *Store) TakeCeremony(ctx context.Context, purpose access.CeremonyPurpose, member access.MemberID, cookie access.CeremonyCookieHash,
	at time.Time,
) (access.Ceremony, error) {
	c := access.Ceremony{Purpose: purpose, Member: member, CookieHash: cookie}
	var ceremonyID [16]byte
	err := s.db(ctx).QueryRow(ctx, `
		DELETE FROM webauthn_ceremonies WHERE cookie_hash = $1 AND purpose = $2 AND member_id IS NOT DISTINCT FROM $3::uuid AND expires_at > $4
		RETURNING id, challenge, created_at, expires_at`,
		cookie[:], string(purpose), ceremonyMember(member), at).Scan(&ceremonyID, &c.Challenge, &c.CreatedAt, &c.ExpiresAt)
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
