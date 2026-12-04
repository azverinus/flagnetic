package access

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/workspace"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// grantColumns are the columns scanGrant reads, prefixed by the grants
// table's alias g.
const grantColumns = `g.id, g.project_id, g.member_id, g.role, g.source, g.provider, g.created_by, g.created_at`

// scanGrant returns a scan target of grantColumns and the grant it fills.
func scanGrant() ([]any, func() access.Grant) {
	var (
		g                          access.Grant
		grantID, projectID, member [16]byte
		role, source               string
		provider                   *string
		createdBy                  *[16]byte
	)
	dest := []any{&grantID, &projectID, &member, &role, &source, &provider, &createdBy, &g.CreatedAt}
	fill := func() access.Grant {
		g.ID, g.Project, g.Member = id.FromBytes[access.Grant](grantID), id.FromBytes[workspace.Project](projectID),
			id.FromBytes[access.Member](member)
		g.Role, g.Source = access.RoleName(role), access.GrantSource(source)
		if provider != nil {
			g.Provider = *provider
		}
		if createdBy != nil {
			g.CreatedBy = id.FromBytes[access.Member](*createdBy)
		}
		return g
	}
	return dest, fill
}

func collectGrants(rows pgx.Rows, err error) ([]access.Grant, error) {
	if err != nil {
		return nil, fmt.Errorf("listing grants: %w", err)
	}
	grants, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (access.Grant, error) {
		dest, grant := scanGrant()
		if scanErr := row.Scan(dest...); scanErr != nil {
			return access.Grant{}, scanErr
		}
		return grant(), nil
	})
	if err != nil {
		return nil, fmt.Errorf("listing grants: %w", err)
	}
	return grants, nil
}

// MemberGrants returns the grants member holds in project, oldest first.
func (s *Store) MemberGrants(ctx context.Context, member access.MemberID, project workspace.ProjectID) ([]access.Grant, error) {
	return collectGrants(s.db(ctx).Query(ctx, `
		SELECT `+grantColumns+` FROM grants g WHERE g.member_id = $1 AND g.project_id = $2
		ORDER BY g.created_at, g.id`, member.Bytes(), project.Bytes()))
}

// ProjectGrants returns every grant of project, oldest first.
func (s *Store) ProjectGrants(ctx context.Context, project workspace.ProjectID) ([]access.Grant, error) {
	return collectGrants(s.db(ctx).Query(ctx, `
		SELECT `+grantColumns+` FROM grants g WHERE g.project_id = $1 ORDER BY g.created_at, g.id`, project.Bytes()))
}

// ProjectGrantees returns the members among members holding a grant in
// project.
func (s *Store) ProjectGrantees(ctx context.Context, project workspace.ProjectID, members []access.MemberID,
) (map[access.MemberID]bool, error) {
	ids := make([][16]byte, len(members))
	for i, m := range members {
		ids[i] = m.Bytes()
	}
	rows, err := s.db(ctx).Query(ctx, `SELECT DISTINCT member_id FROM grants WHERE project_id = $1 AND member_id = ANY ($2)`,
		project.Bytes(), ids)
	if err != nil {
		return nil, fmt.Errorf("reading the members granted a project: %w", err)
	}
	defer rows.Close()
	out := map[access.MemberID]bool{}
	for rows.Next() {
		var m [16]byte
		if err := rows.Scan(&m); err != nil {
			return nil, fmt.Errorf("reading the members granted a project: %w", err)
		}
		out[id.FromBytes[access.Member](m)] = true
	}
	return out, rows.Err()
}

// GrantedProjects returns the projects member holds a grant in.
func (s *Store) GrantedProjects(ctx context.Context, member access.MemberID) ([]workspace.ProjectID, error) {
	rows, err := s.db(ctx).Query(ctx, `SELECT DISTINCT project_id FROM grants WHERE member_id = $1`, member.Bytes())
	if err != nil {
		return nil, fmt.Errorf("listing a member's projects: %w", err)
	}
	ids, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (workspace.ProjectID, error) {
		var p [16]byte
		scanErr := row.Scan(&p)
		return id.FromBytes[workspace.Project](p), scanErr
	})
	if err != nil {
		return nil, fmt.Errorf("listing a member's projects: %w", err)
	}
	return ids, nil
}

// providerOf is the provider column of g: NULL unless a provider made it.
func providerOf(g access.Grant) *string {
	if g.Provider == "" {
		return nil
	}
	return &g.Provider
}

// ProviderGrants returns the grants the group mappings of the auth provider
// with slug made to member, in every project, oldest first.
func (s *Store) ProviderGrants(ctx context.Context, member access.MemberID, provider string) ([]access.Grant, error) {
	return collectGrants(s.db(ctx).Query(ctx, `
		SELECT `+grantColumns+` FROM grants g WHERE g.member_id = $1 AND g.source = 'sso' AND g.provider = $2
		ORDER BY g.created_at, g.id`, member.Bytes(), provider))
}

// ProviderMadeAccess reports whether the group mappings of the auth provider
// with slug made any grant or any instance admin.
func (s *Store) ProviderMadeAccess(ctx context.Context, provider string) (bool, error) {
	var made bool
	err := s.db(ctx).QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM grants WHERE provider = $1)
		    OR EXISTS (SELECT 1 FROM members WHERE instance_admin_provider = $1)`, provider).Scan(&made)
	if err != nil {
		return false, fmt.Errorf("looking for what an auth provider granted: %w", err)
	}
	return made, nil
}

// errAlreadyGranted refuses a grant the member holds already from the same
// source.
var errAlreadyGranted = apperrors.Conflict("already_granted", "the member holds this role from this source already")

// CreateGrant stores g; the same member, role and source in the project
// twice is refused already_granted.
func (s *Store) CreateGrant(ctx context.Context, g access.Grant) error {
	var createdBy any
	if !g.CreatedBy.IsZero() {
		createdBy = g.CreatedBy.Bytes()
	}
	_, err := s.db(ctx).Exec(ctx, `
		INSERT INTO grants (id, project_id, member_id, role, source, provider, created_by, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
		g.ID.Bytes(), g.Project.Bytes(), g.Member.Bytes(), string(g.Role), string(g.Source), providerOf(g), createdBy, g.CreatedAt)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return errAlreadyGranted.WithCause(err)
	}
	return err
}

// CreateGrantUnlessHeld stores g, unless the member holds the role in the
// project from the same source already, and reports whether it did.
func (s *Store) CreateGrantUnlessHeld(ctx context.Context, g access.Grant) (bool, error) {
	var createdBy any
	if !g.CreatedBy.IsZero() {
		createdBy = g.CreatedBy.Bytes()
	}
	tag, err := s.db(ctx).Exec(ctx, `
		INSERT INTO grants (id, project_id, member_id, role, source, provider, created_by, created_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		ON CONFLICT DO NOTHING`,
		g.ID.Bytes(), g.Project.Bytes(), g.Member.Bytes(), string(g.Role), string(g.Source), providerOf(g), createdBy, g.CreatedAt)
	if err != nil {
		return false, fmt.Errorf("making a grant: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}

// DeleteGrant removes the grant of project with the identifier and returns
// it; ErrNotFound when the project holds none.
func (s *Store) DeleteGrant(ctx context.Context, project workspace.ProjectID, grant access.GrantID) (access.Grant, error) {
	dest, deleted := scanGrant()
	err := s.db(ctx).QueryRow(ctx, `
		DELETE FROM grants g WHERE g.project_id = $1 AND g.id = $2 RETURNING `+grantColumns,
		project.Bytes(), grant.Bytes()).Scan(dest...)
	if errors.Is(err, pgx.ErrNoRows) {
		return access.Grant{}, appaccess.ErrNotFound
	}
	if err != nil {
		return access.Grant{}, fmt.Errorf("deleting a grant: %w", err)
	}
	return deleted(), nil
}

// LockGrant returns the grant of project with the identifier, locked until
// the transaction ends; ErrNotFound when the project holds none.
func (s *Store) LockGrant(ctx context.Context, project workspace.ProjectID, grant access.GrantID) (access.Grant, error) {
	dest, locked := scanGrant()
	err := s.db(ctx).QueryRow(ctx, `
		SELECT `+grantColumns+` FROM grants g WHERE g.project_id = $1 AND g.id = $2 FOR UPDATE`,
		project.Bytes(), grant.Bytes()).Scan(dest...)
	if errors.Is(err, pgx.ErrNoRows) {
		return access.Grant{}, appaccess.ErrNotFound
	}
	if err != nil {
		return access.Grant{}, fmt.Errorf("locking a grant: %w", err)
	}
	return locked(), nil
}

// ProjectMembers returns the members holding grants in project, ordered by
// email, each with their grants oldest first, in one query.
func (s *Store) ProjectMembers(ctx context.Context, project workspace.ProjectID) ([]appaccess.ProjectMember, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT `+memberColumns+`, `+grantColumns+`
		FROM grants g JOIN members m ON m.id = g.member_id
		WHERE g.project_id = $1
		ORDER BY lower(m.email) COLLATE "C", m.id, g.created_at, g.id`, project.Bytes())
	if err != nil {
		return nil, fmt.Errorf("listing a project's members: %w", err)
	}
	defer rows.Close()
	var out []appaccess.ProjectMember
	for rows.Next() {
		memberDest, member := scanMember()
		grantDest, grant := scanGrant()
		if err := rows.Scan(append(memberDest, grantDest...)...); err != nil {
			return nil, fmt.Errorf("listing a project's members: %w", err)
		}
		m, g := member(), grant()
		if n := len(out); n == 0 || out[n-1].Member.ID != m.ID {
			out = append(out, appaccess.ProjectMember{Member: m})
		}
		out[len(out)-1].Grants = append(out[len(out)-1].Grants, g)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("listing a project's members: %w", err)
	}
	return out, nil
}

// ProjectMemberCounts returns how many active members hold a grant in each
// of projects, in one query.
func (s *Store) ProjectMemberCounts(ctx context.Context, projects []workspace.ProjectID) (map[workspace.ProjectID]int, error) {
	keys := make([][16]byte, len(projects))
	for i, p := range projects {
		keys[i] = p.Bytes()
	}
	rows, err := s.db(ctx).Query(ctx, `
		SELECT g.project_id, count(DISTINCT g.member_id) AS member_count
		FROM grants g JOIN members m ON m.id = g.member_id AND m.status = 'active'
		WHERE g.project_id = ANY($1)
		GROUP BY g.project_id`, keys)
	if err != nil {
		return nil, fmt.Errorf("counting projects' members: %w", err)
	}
	counts := map[workspace.ProjectID]int{}
	var (
		project [16]byte
		n       int
	)
	if _, err := pgx.ForEachRow(rows, []any{&project, &n}, func() error {
		counts[id.FromBytes[workspace.Project](project)] = n
		return nil
	}); err != nil {
		return nil, fmt.Errorf("counting projects' members: %w", err)
	}
	return counts, nil
}

// ProjectKeyAndName returns the key and the name of project; ErrNotFound when
// it no longer exists.
func (s *Store) ProjectKeyAndName(ctx context.Context, project workspace.ProjectID) (key, name string, err error) {
	err = s.db(ctx).QueryRow(ctx, `SELECT key, name FROM projects WHERE id = $1`, project.Bytes()).Scan(&key, &name)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", appaccess.ErrNotFound
	}
	if err != nil {
		return "", "", fmt.Errorf("reading a project's key and name: %w", err)
	}
	return key, name, nil
}
