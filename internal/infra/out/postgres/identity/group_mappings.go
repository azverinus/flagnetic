package identity

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	appidentity "github.com/azverinus/flagnetic/internal/app/identity"
	"github.com/azverinus/flagnetic/internal/domain/identity"
	"github.com/azverinus/flagnetic/internal/domain/workspace"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

var _ appidentity.MappingStore = (*Store)(nil)

// collectRows reads the rows of a query that listed what, or its failure.
func collectRows[T any](rows pgx.Rows, err error, what string, scan func(pgx.CollectableRow) (T, error)) ([]T, error) {
	if err != nil {
		return nil, fmt.Errorf("listing %s: %w", what, err)
	}
	out, err := pgx.CollectRows(rows, scan)
	if err != nil {
		return nil, fmt.Errorf("listing %s: %w", what, err)
	}
	return out, nil
}

// GroupMappings returns the provider's mappings in order, each project named
// by its key.
func (s *Store) GroupMappings(ctx context.Context, provider identity.ProviderID) ([]identity.GroupMapping, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT m."group", m.all_members, m.project_id, p.key, m.role, m.instance_admin
		FROM group_mappings m LEFT JOIN projects p ON p.id = m.project_id
		WHERE m.provider_id = $1 ORDER BY m.position`, provider.Bytes())
	return collectRows(rows, err, "group mappings",
		func(row pgx.CollectableRow) (identity.GroupMapping, error) {
			var (
				m         identity.GroupMapping
				projectID *[16]byte
				key, role *string
			)
			err := row.Scan(&m.Group, &m.AllMembers, &projectID, &key, &role, &m.InstanceAdmin)
			if projectID != nil {
				m.Project, m.ProjectKey, m.Role = id.FromBytes[workspace.Project](*projectID), *key, *role
			}
			return m, err
		})
}

// GroupMappingsVersion returns the version of the provider's list.
func (s *Store) GroupMappingsVersion(ctx context.Context, provider identity.ProviderID) (int64, error) {
	var v int64
	if err := s.db(ctx).QueryRow(ctx, `SELECT group_mappings_version FROM auth_providers WHERE id = $1`, provider.Bytes()).Scan(&v); err != nil {
		return 0, fmt.Errorf("reading the version of group mappings: %w", err)
	}
	return v, nil
}

// AdvanceGroupMappingsVersion moves the version of the provider's list on and
// returns the new one.
func (s *Store) AdvanceGroupMappingsVersion(ctx context.Context, provider identity.ProviderID) (int64, error) {
	var v int64
	err := s.db(ctx).QueryRow(ctx, `
		UPDATE auth_providers SET group_mappings_version = group_mappings_version + 1 WHERE id = $1
		RETURNING group_mappings_version`, provider.Bytes()).Scan(&v)
	if err != nil {
		return 0, fmt.Errorf("advancing the version of group mappings: %w", err)
	}
	return v, nil
}

// ReplaceGroupMappings stores mappings as the provider's whole list, in one
// statement for all the new rows.
func (s *Store) ReplaceGroupMappings(ctx context.Context, provider identity.ProviderID, mappings []identity.GroupMapping) error {
	groups := make([]string, len(mappings))
	everybody := make([]bool, len(mappings))
	projects := make([]pgtype.UUID, len(mappings))
	roles := make([]*string, len(mappings))
	admins := make([]bool, len(mappings))
	for i, m := range mappings {
		groups[i], everybody[i], admins[i] = m.Group, m.AllMembers, m.InstanceAdmin
		if !m.InstanceAdmin {
			projects[i], roles[i] = pgtype.UUID{Bytes: m.Project.Bytes(), Valid: true}, &mappings[i].Role
		}
	}
	if _, err := s.db(ctx).Exec(ctx, `DELETE FROM group_mappings WHERE provider_id = $1`, provider.Bytes()); err != nil {
		return fmt.Errorf("clearing group mappings: %w", err)
	}
	_, err := s.db(ctx).Exec(ctx, `
		INSERT INTO group_mappings (provider_id, position, "group", all_members, project_id, role, instance_admin)
		SELECT $1::uuid, n.ord - 1, n."group", n.all_members, n.project_id, n.role, n.instance_admin
		FROM unnest($2::text[], $3::boolean[], $4::uuid[], $5::text[], $6::boolean[])
		     WITH ORDINALITY AS n("group", all_members, project_id, role, instance_admin, ord)`,
		provider.Bytes(), groups, everybody, projects, roles, admins)
	if err != nil {
		return fmt.Errorf("storing group mappings: %w", err)
	}
	return nil
}

// StoreGroupClaim stores groups as what member claimed at provider at at.
func (s *Store) StoreGroupClaim(ctx context.Context, provider identity.ProviderID, member identity.MemberID, groups []string, at time.Time) error {
	_, err := s.db(ctx).Exec(ctx, `
		INSERT INTO group_claims (member_id, provider_id, groups, at) VALUES ($1, $2, $3, $4)
		ON CONFLICT (member_id, provider_id) DO UPDATE SET groups = EXCLUDED.groups, at = EXCLUDED.at`,
		member.Bytes(), provider.Bytes(), append([]string{}, groups...), at)
	if err != nil {
		return fmt.Errorf("storing a group claim: %w", err)
	}
	return nil
}

// DeleteGroupClaim deletes what member last claimed at provider, and reports
// whether they had claimed anything.
func (s *Store) DeleteGroupClaim(ctx context.Context, provider identity.ProviderID, member identity.MemberID) (bool, error) {
	tag, err := s.db(ctx).Exec(ctx, `DELETE FROM group_claims WHERE provider_id = $1 AND member_id = $2`, provider.Bytes(), member.Bytes())
	if err != nil {
		return false, fmt.Errorf("deleting a group claim: %w", err)
	}
	return tag.RowsAffected() > 0, nil
}

// HasGroupClaim reports whether a groups claim is stored for member at
// provider.
func (s *Store) HasGroupClaim(ctx context.Context, provider identity.ProviderID, member identity.MemberID) (bool, error) {
	var has bool
	err := s.db(ctx).QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM group_claims WHERE provider_id = $1 AND member_id = $2)`,
		provider.Bytes(), member.Bytes()).Scan(&has)
	if err != nil {
		return false, fmt.Errorf("reading whether a member claimed groups: %w", err)
	}
	return has, nil
}

// KnownGroups returns the groups of every member the provider knows: who
// claimed groups at it, is in one of its SCIM groups or holds an identity at
// it. The groups are the union of the claim and the SCIM groups, and the
// members are ordered. A member in no group is listed with none, so that
// running the mappings for them takes away what the provider granted.
func (s *Store) KnownGroups(ctx context.Context, provider identity.ProviderID) ([]appidentity.GroupClaim, error) {
	rows, err := s.db(ctx).Query(ctx, `
		WITH memberships AS (
			SELECT member_id, groups FROM group_claims WHERE provider_id = $1
			UNION ALL
			SELECT sm.member_id, ARRAY[g.display_name]
			FROM scim_group_members sm JOIN scim_groups g ON g.id = sm.group_id
			WHERE g.provider_id = $1
			UNION ALL
			SELECT member_id, '{}' FROM identities WHERE provider_id = $1
		)
		SELECT m.member_id, coalesce(array_agg(DISTINCT x.g ORDER BY x.g) FILTER (WHERE x.g IS NOT NULL), '{}')
		FROM memberships m LEFT JOIN LATERAL unnest(m.groups) AS x(g) ON true
		GROUP BY m.member_id
		ORDER BY m.member_id`, provider.Bytes())
	return collectRows(rows, err, "known groups", func(row pgx.CollectableRow) (appidentity.GroupClaim, error) {
		var (
			c      appidentity.GroupClaim
			member [16]byte
		)
		err := row.Scan(&member, &c.Groups)
		c.Member = id.FromBytes[identity.Member](member)
		return c, err
	})
}

// MembershipOf returns what the provider knows of member: the groups they are
// in, the union of what they last claimed there and the names of its SCIM
// groups they are in, ordered by name; and whether it knows them at all, by a
// claim, even an empty one, a SCIM group or an identity.
func (s *Store) MembershipOf(ctx context.Context, provider identity.ProviderID, member identity.MemberID) (identity.Membership, error) {
	var m identity.Membership
	err := s.db(ctx).QueryRow(ctx, `
		WITH claimed AS (
			SELECT groups FROM group_claims WHERE provider_id = $1 AND member_id = $2
		), pushed AS (
			SELECT g.display_name
			FROM scim_group_members sm JOIN scim_groups g ON g.id = sm.group_id
			WHERE g.provider_id = $1 AND sm.member_id = $2
		)
		SELECT EXISTS (SELECT 1 FROM claimed) OR EXISTS (SELECT 1 FROM pushed)
		       OR EXISTS (SELECT 1 FROM identities WHERE provider_id = $1 AND member_id = $2),
		       (SELECT coalesce(array_agg(DISTINCT u.g ORDER BY u.g), '{}')
		        FROM (SELECT unnest(groups) AS g FROM claimed UNION ALL SELECT display_name FROM pushed) u)`,
		provider.Bytes(), member.Bytes()).Scan(&m.Known, &m.Groups)
	if err != nil {
		return identity.Membership{}, fmt.Errorf("reading what a provider knows of a member: %w", err)
	}
	return m, nil
}
