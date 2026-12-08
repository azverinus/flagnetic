package access

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/workspace"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// memberColumns are the columns scanMember reads, prefixed by the members
// table's alias m.
const memberColumns = `m.id, m.email, m.display_name, m.status, m.instance_admin, m.instance_admin_provider, m.locale, m.provider, m.external_id, m.password_set_by_creator, m.created_at`

// scanMember returns a scan target of memberColumns and the member it fills.
func scanMember() ([]any, func() access.Member) {
	var (
		memberID [16]byte
		m        access.Member
		status   string
		provider *string
		locale   *string
		scim     *string
		external *string
	)
	return []any{&memberID, &m.Email, &m.DisplayName, &status, &m.InstanceAdmin, &provider, &locale, &scim, &external, &m.CreatorSetPassword, &m.CreatedAt}, func() access.Member {
		m.ID, m.Status = id.FromBytes[access.Member](memberID), access.MemberStatus(status)
		if provider != nil {
			m.InstanceAdminProvider = *provider
		}
		if locale != nil {
			m.Locale = *locale
		}
		if scim != nil {
			m.Provider = *scim
		}
		if external != nil {
			m.ExternalID = *external
		}
		return m
	}
}

// MemberByEmail returns the member whose email is email whatever the case of
// its ASCII letters, with their password hash ("" for none); ErrNotFound when
// there is none. PostgreSQL's lower() under a non-C collation also folds
// letters outside ASCII (U+212A KELVIN SIGN to k), so what the lookup finds is
// checked to be the same address under ASCII folding, else it is not found.
func (s *Store) MemberByEmail(ctx context.Context, email string) (access.Member, string, error) {
	dest, member := scanMember()
	var hash *string
	err := s.db(ctx).QueryRow(ctx, `SELECT `+memberColumns+`, m.password_hash FROM members m WHERE lower(m.email) = lower($1)`,
		email).Scan(append(dest, &hash)...)
	if errors.Is(err, pgx.ErrNoRows) {
		return access.Member{}, "", appaccess.ErrNotFound
	}
	if err != nil {
		return access.Member{}, "", fmt.Errorf("reading a member by email: %w", err)
	}
	found := member()
	if !access.SameEmail(found.Email, email) {
		return access.Member{}, "", appaccess.ErrNotFound
	}
	if hash == nil {
		return found, "", nil
	}
	return found, *hash, nil
}

// MemberByID returns the member with the identifier; ErrNotFound when
// there is none.
func (s *Store) MemberByID(ctx context.Context, member access.MemberID) (access.Member, error) {
	dest, m := scanMember()
	err := s.db(ctx).QueryRow(ctx, `SELECT `+memberColumns+` FROM members m WHERE m.id = $1`, member.Bytes()).Scan(dest...)
	if errors.Is(err, pgx.ErrNoRows) {
		return access.Member{}, appaccess.ErrNotFound
	}
	if err != nil {
		return access.Member{}, fmt.Errorf("reading a member: %w", err)
	}
	return m(), nil
}

// MembersByID returns each of members that exists, by identifier.
func (s *Store) MembersByID(ctx context.Context, members []access.MemberID) (map[access.MemberID]access.Member, error) {
	ids := make([][16]byte, len(members))
	for i, m := range members {
		ids[i] = m.Bytes()
	}
	rows, err := s.db(ctx).Query(ctx, `SELECT `+memberColumns+` FROM members m WHERE m.id = ANY ($1)`, ids)
	if err != nil {
		return nil, fmt.Errorf("reading members: %w", err)
	}
	defer rows.Close()
	out := make(map[access.MemberID]access.Member, len(members))
	for rows.Next() {
		dest, m := scanMember()
		if err := rows.Scan(dest...); err != nil {
			return nil, fmt.Errorf("reading members: %w", err)
		}
		found := m()
		out[found.ID] = found
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading members: %w", err)
	}
	return out, nil
}

// MemberByExternalID returns the member the provider with this slug
// provisioned with externalID as their external ID; ErrNotFound when there is
// none.
func (s *Store) MemberByExternalID(ctx context.Context, provider, externalID string) (access.Member, error) {
	dest, m := scanMember()
	err := s.db(ctx).QueryRow(ctx, `SELECT `+memberColumns+` FROM members m WHERE m.provider = $1 AND m.external_id = $2`,
		provider, externalID).Scan(dest...)
	if errors.Is(err, pgx.ErrNoRows) {
		return access.Member{}, appaccess.ErrNotFound
	}
	if err != nil {
		return access.Member{}, fmt.Errorf("reading a member by external ID: %w", err)
	}
	return m(), nil
}

// MemberEmails returns the email address of each of members that exists,
// as the member signs in with it.
func (s *Store) MemberEmails(ctx context.Context, members []access.MemberID) (map[access.MemberID]string, error) {
	ids := make([][16]byte, len(members))
	for i, m := range members {
		ids[i] = m.Bytes()
	}
	rows, err := s.db(ctx).Query(ctx, `SELECT id, email FROM members WHERE id = ANY ($1)`, ids)
	if err != nil {
		return nil, fmt.Errorf("reading the emails of members: %w", err)
	}
	defer rows.Close()
	out := make(map[access.MemberID]string, len(members))
	for rows.Next() {
		var (
			memberID [16]byte
			email    string
		)
		if err := rows.Scan(&memberID, &email); err != nil {
			return nil, fmt.Errorf("reading the emails of members: %w", err)
		}
		out[id.FromBytes[access.Member](memberID)] = email
	}
	return out, rows.Err()
}

// ProjectMemberEmails returns the email address of each of members that
// holds a grant in project; any other member is absent.
func (s *Store) ProjectMemberEmails(ctx context.Context, project workspace.ProjectID, members []access.MemberID) (map[access.MemberID]string, error) {
	ids := make([][16]byte, len(members))
	for i, m := range members {
		ids[i] = m.Bytes()
	}
	rows, err := s.db(ctx).Query(ctx, `
		SELECT m.id, m.email FROM members m
		WHERE m.id = ANY ($1)
		  AND EXISTS (SELECT 1 FROM grants g WHERE g.member_id = m.id AND g.project_id = $2)`, ids, project.Bytes())
	if err != nil {
		return nil, fmt.Errorf("reading the emails of a project's members: %w", err)
	}
	defer rows.Close()
	out := make(map[access.MemberID]string, len(members))
	for rows.Next() {
		var (
			memberID [16]byte
			email    string
		)
		if err := rows.Scan(&memberID, &email); err != nil {
			return nil, fmt.Errorf("reading the emails of a project's members: %w", err)
		}
		out[id.FromBytes[access.Member](memberID)] = email
	}
	return out, rows.Err()
}

// SetPasswordHash replaces the password hash of member with that of one they
// chose, so it is no longer their creator's, and ends the sign-ins begun with
// the one before. That is a statement of its own: one that waited for a
// sign-in holding the member would not see what it began.
func (s *Store) SetPasswordHash(ctx context.Context, member access.MemberID, hash string, at time.Time) error {
	if _, err := s.db(ctx).Exec(ctx, `
		UPDATE members SET password_hash = $2, password_set_at = $3, password_set_by_creator = false, updated_at = $3 WHERE id = $1`,
		member.Bytes(), hash, at); err != nil {
		return err
	}
	return s.endPendingSignIns(ctx, member)
}

// UpgradePasswordHash replaces the password hash of member with another of
// the same password, whoever chose it, and ends the sign-ins begun with it, as
// SetPasswordHash does.
func (s *Store) UpgradePasswordHash(ctx context.Context, member access.MemberID, hash string, at time.Time) error {
	return s.storePasswordHash(ctx, member, hash, at)
}

// SetInvitedPasswordHash stores the hash of the password member accepts their
// invitation with, and ends the sign-ins begun with one before, as
// SetPasswordHash does. A member whose creator had set their password before
// they were deactivated and invited again stays marked: what the creator opened
// with it is still there.
func (s *Store) SetInvitedPasswordHash(ctx context.Context, member access.MemberID, hash string, at time.Time) error {
	return s.storePasswordHash(ctx, member, hash, at)
}

// storePasswordHash replaces the password hash of member, leaves the mark that
// their creator set it as it is, and ends the sign-ins begun with the one
// before.
func (s *Store) storePasswordHash(ctx context.Context, member access.MemberID, hash string, at time.Time) error {
	if _, err := s.db(ctx).Exec(ctx, `UPDATE members SET password_hash = $2, password_set_at = $3, updated_at = $3 WHERE id = $1`,
		member.Bytes(), hash, at); err != nil {
		return err
	}
	return s.endPendingSignIns(ctx, member)
}

// RemoveCreatorPassword removes the password their creator set from member, if
// they still hold it, with the mark that it was, and ends the sign-ins begun
// with it, as SetPasswordHash does.
func (s *Store) RemoveCreatorPassword(ctx context.Context, member access.MemberID, at time.Time) error {
	if _, err := s.db(ctx).Exec(ctx, `
		UPDATE members SET password_hash = NULL, password_set_at = NULL, password_set_by_creator = false, updated_at = $2 WHERE id = $1`,
		member.Bytes(), at); err != nil {
		return err
	}
	return s.endPendingSignIns(ctx, member)
}

// ClearPasswordHash removes the password of member, and ends the sign-ins
// begun with it, as SetPasswordHash does. A member whose creator had set it
// stays marked: what was opened with it is still there.
func (s *Store) ClearPasswordHash(ctx context.Context, member access.MemberID, at time.Time) error {
	if _, err := s.db(ctx).Exec(ctx, `UPDATE members SET password_hash = NULL, password_set_at = NULL, updated_at = $2 WHERE id = $1`,
		member.Bytes(), at); err != nil {
		return err
	}
	return s.endPendingSignIns(ctx, member)
}

// PasswordSetAt returns when member set the password they hold; nil when
// they hold none. ErrNotFound when no member has the identifier.
func (s *Store) PasswordSetAt(ctx context.Context, member access.MemberID) (*time.Time, error) {
	var at *time.Time
	err := s.db(ctx).QueryRow(ctx, `SELECT password_set_at FROM members WHERE id = $1`, member.Bytes()).Scan(&at)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, appaccess.ErrNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("reading when a member set their password: %w", err)
	}
	if at != nil {
		utc := at.UTC()
		at = &utc
	}
	return at, nil
}

// RecordSignIn records that member signed in at.
func (s *Store) RecordSignIn(ctx context.Context, member access.MemberID, at time.Time) error {
	_, err := s.db(ctx).Exec(ctx, `UPDATE members SET last_sign_in_at = $2 WHERE id = $1`, member.Bytes(), at)
	return err
}

// LockMemberByEmail returns the member whose email is email whatever its
// case, locked until the transaction ends; ErrNotFound when there is none.
func (s *Store) LockMemberByEmail(ctx context.Context, email string) (access.Member, error) {
	dest, member := scanMember()
	err := s.db(ctx).QueryRow(ctx, `SELECT `+memberColumns+` FROM members m WHERE lower(m.email) = lower($1) FOR UPDATE`,
		email).Scan(dest...)
	if errors.Is(err, pgx.ErrNoRows) {
		return access.Member{}, appaccess.ErrNotFound
	}
	if err != nil {
		return access.Member{}, fmt.Errorf("locking a member by email: %w", err)
	}
	return member(), nil
}

// LockMemberPassword returns the member with the identifier and their
// password hash ("" for none), locked until the transaction ends;
// ErrNotFound when there is none.
func (s *Store) LockMemberPassword(ctx context.Context, member access.MemberID) (access.Member, string, error) {
	dest, m := scanMember()
	var hash *string
	err := s.db(ctx).QueryRow(ctx, `SELECT `+memberColumns+`, m.password_hash FROM members m WHERE m.id = $1 FOR UPDATE`,
		member.Bytes()).Scan(append(dest, &hash)...)
	if errors.Is(err, pgx.ErrNoRows) {
		return access.Member{}, "", appaccess.ErrNotFound
	}
	if err != nil {
		return access.Member{}, "", fmt.Errorf("locking a member with their password: %w", err)
	}
	if hash == nil {
		return m(), "", nil
	}
	return m(), *hash, nil
}

// SetInstanceAdmin makes member an instance admin or not.
func (s *Store) SetInstanceAdmin(ctx context.Context, member access.MemberID, instanceAdmin bool, at time.Time) error {
	_, err := s.db(ctx).Exec(ctx, `UPDATE members SET instance_admin = $2, updated_at = $3 WHERE id = $1`, member.Bytes(), instanceAdmin, at)
	return err
}

// memberViewQuery reads members as an instance admin sees them, with the
// projects each holds a grant in counted in the same statement, so a page
// of members costs one query whatever its length. An invited member counts
// none: they work in no project until they join. A deactivated member keeps
// their count, since their grants stay.
const memberViewQuery = `SELECT ` + memberColumns + `, m.last_sign_in_at,
	CASE WHEN m.status = 'invited' THEN 0
	     ELSE (SELECT count(DISTINCT g.project_id) FROM grants g WHERE g.member_id = m.id) END AS project_count
	FROM members m`

func scanMemberView(row pgx.Row) (appaccess.MemberView, error) {
	dest, member := scanMember()
	var v appaccess.MemberView
	if err := row.Scan(append(dest, &v.LastSignInAt, &v.ProjectCount)...); err != nil {
		return appaccess.MemberView{}, err
	}
	v.Member = member()
	return v, nil
}

// Members returns the members f selects, ordered by email whatever its
// case.
func (s *Store) Members(ctx context.Context, f appaccess.MemberFilter) ([]appaccess.MemberView, error) {
	statuses := make([]string, len(f.Statuses))
	for i, st := range f.Statuses {
		statuses[i] = string(st)
	}
	rows, err := s.db(ctx).Query(ctx, memberViewQuery+`
		WHERE (coalesce(cardinality($1::text[]), 0) = 0 OR m.status = ANY ($1))
		AND ($2 = '' OR position(lower($2) in lower(m.email)) > 0 OR position(lower($2) in lower(m.display_name)) > 0)
		ORDER BY lower(m.email) COLLATE "C", m.id`, statuses, f.Q)
	if err != nil {
		return nil, fmt.Errorf("listing members: %w", err)
	}
	views, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (appaccess.MemberView, error) { return scanMemberView(row) })
	if err != nil {
		return nil, fmt.Errorf("listing members: %w", err)
	}
	return views, nil
}

// MemberView returns one member as an instance admin sees them;
// ErrNotFound when none has the identifier.
func (s *Store) MemberView(ctx context.Context, member access.MemberID) (appaccess.MemberView, error) {
	v, err := scanMemberView(s.db(ctx).QueryRow(ctx, memberViewQuery+` WHERE m.id = $1`, member.Bytes()))
	if errors.Is(err, pgx.ErrNoRows) {
		return appaccess.MemberView{}, appaccess.ErrNotFound
	}
	if err != nil {
		return appaccess.MemberView{}, fmt.Errorf("reading a member: %w", err)
	}
	return v, nil
}

// LockInstanceAdmins takes, until the transaction ends, the lock every
// change that could leave the instance without an active instance admin
// holds. The key names the schema too, so instances sharing a database in
// separate schemas do not wait on each other.
func (s *Store) LockInstanceAdmins(ctx context.Context) error {
	_, err := s.db(ctx).Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('flagnetic.access.instance_admins@' || current_schema()))`)
	return err
}

// LockMember returns the member, locked until the transaction ends, and
// whether they hold a password; ErrNotFound when none has the identifier.
// The lock excludes every other LockMember of the member but not a row
// merely referring to them: a change to a member never removes them, and a
// unit of work holding a member while it waits on rows another holds (an
// inviter deactivated waits on the invitations they issued) would otherwise
// deadlock with that other inserting a row naming the member (accepting one
// of those invitations makes a grant created by the inviter).
func (s *Store) LockMember(ctx context.Context, member access.MemberID) (access.Member, bool, error) {
	dest, m := scanMember()
	var holdsPassword bool
	err := s.db(ctx).QueryRow(ctx, `SELECT `+memberColumns+`, m.password_hash IS NOT NULL FROM members m WHERE m.id = $1 FOR NO KEY UPDATE`,
		member.Bytes()).Scan(append(dest, &holdsPassword)...)
	if errors.Is(err, pgx.ErrNoRows) {
		return access.Member{}, false, appaccess.ErrNotFound
	}
	if err != nil {
		return access.Member{}, false, fmt.Errorf("locking a member: %w", err)
	}
	return m(), holdsPassword, nil
}

// OtherActiveInstanceAdmins counts the active instance admins other than
// member.
func (s *Store) OtherActiveInstanceAdmins(ctx context.Context, member access.MemberID) (int, error) {
	var n int
	err := s.db(ctx).QueryRow(ctx, `SELECT count(*) FROM members WHERE instance_admin AND status = 'active' AND id <> $1`,
		member.Bytes()).Scan(&n)
	return n, err
}

// SaveMember stores m's email, display name, status, instance admin switch
// with the provider that made it, and locale, NULL when the member follows
// the browser.
func (s *Store) SaveMember(ctx context.Context, m access.Member, at time.Time) error {
	var locale, provider *string
	if m.Locale != "" {
		locale = &m.Locale
	}
	if m.InstanceAdminProvider != "" {
		provider = &m.InstanceAdminProvider
	}
	_, err := s.db(ctx).Exec(ctx, `
		UPDATE members SET email = $2, display_name = $3, status = $4, instance_admin = $5, instance_admin_provider = $6,
		                   locale = $7, updated_at = $8
		WHERE id = $1`,
		m.ID.Bytes(), m.Email, m.DisplayName, string(m.Status), m.InstanceAdmin, provider, locale, at)
	return emailTaken(err)
}

// RevokeMemberSessions ends every session of member not ended yet at at,
// and returns how many it ended.
func (s *Store) RevokeMemberSessions(ctx context.Context, member access.MemberID, at time.Time) (int, error) {
	tag, err := s.db(ctx).Exec(ctx, `UPDATE sessions SET revoked_at = $2 WHERE member_id = $1 AND revoked_at IS NULL`, member.Bytes(), at)
	if err != nil {
		return 0, fmt.Errorf("revoking a member's sessions: %w", err)
	}
	return int(tag.RowsAffected()), nil
}

// RevokePersonalTokens revokes every personal access token of member not
// revoked yet at at, and returns how many it revoked.
func (s *Store) RevokePersonalTokens(ctx context.Context, member access.MemberID, at time.Time) (int, error) {
	tag, err := s.db(ctx).Exec(ctx, `
		UPDATE api_tokens SET revoked_at = $2 WHERE kind = 'personal' AND member_id = $1 AND revoked_at IS NULL`, member.Bytes(), at)
	if err != nil {
		return 0, fmt.Errorf("revoking a member's tokens: %w", err)
	}
	return int(tag.RowsAffected()), nil
}

// ActiveInstanceAdmins returns the active members who are instance admins,
// ordered by email whatever its case.
func (s *Store) ActiveInstanceAdmins(ctx context.Context) ([]access.Member, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT `+memberColumns+`
		FROM members m
		WHERE m.status = 'active' AND m.instance_admin
		ORDER BY lower(m.email) COLLATE "C", m.id`)
	if err != nil {
		return nil, fmt.Errorf("listing the instance admins: %w", err)
	}
	members, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (access.Member, error) {
		dest, member := scanMember()
		if scanErr := row.Scan(dest...); scanErr != nil {
			return access.Member{}, scanErr
		}
		return member(), nil
	})
	if err != nil {
		return nil, fmt.Errorf("listing the instance admins: %w", err)
	}
	return members, nil
}
