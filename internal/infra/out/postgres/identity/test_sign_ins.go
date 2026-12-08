package identity

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	appidentity "github.com/azverinus/flagnetic/internal/app/identity"
	"github.com/azverinus/flagnetic/internal/domain/identity"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// testResult is the result of a test sign-in as its column holds it.
type testResult struct {
	Claims         *testClaims      `json:"claims,omitempty"`
	Outcome        string           `json:"outcome"`
	Member         *testMember      `json:"member,omitempty"`
	Code           string           `json:"code,omitempty"`
	Provider       string           `json:"provider,omitempty"`
	RequiredGroups []string         `json:"required_groups,omitempty"`
	MatchedGroups  []string         `json:"matched_groups,omitempty"`
	Grants         []testMappedRole `json:"grants,omitempty"`
	InstanceAdmin  bool             `json:"instance_admin,omitempty"`
}

type testClaims struct {
	Subject       string `json:"subject"`
	Email         string `json:"email"`
	EmailVerified bool   `json:"email_verified"`
	HostedDomain  string `json:"hosted_domain,omitempty"`
	Name          string `json:"name"`
	// Groups is null when the provider claimed no list of strings.
	Groups []string `json:"groups"`
}

type testMember struct {
	// ID is null for a member a sign-in would have created.
	ID          *string `json:"id"`
	Email       string  `json:"email"`
	DisplayName string  `json:"display_name"`
}

type testMappedRole struct {
	Project    string   `json:"project"`
	Role       string   `json:"role"`
	Groups     []string `json:"groups"`
	AllMembers bool     `json:"all_members"`
}

func testResultOf(t identity.TestSignIn) testResult {
	out := testResult{
		Outcome: string(t.Verdict.Outcome), Code: t.Verdict.Code, Provider: t.Verdict.Provider,
		RequiredGroups: t.RequiredGroups, MatchedGroups: t.MatchedGroups, InstanceAdmin: t.InstanceAdmin,
	}
	if c := t.Claims; c != nil {
		out.Claims = &testClaims{
			Subject: c.Subject, Email: c.Email, EmailVerified: c.EmailVerified, HostedDomain: c.HostedDomain, Name: c.Name, Groups: groupsOf(*c),
		}
	}
	if m := t.Verdict.Member; m != nil {
		out.Member = &testMember{Email: m.Email, DisplayName: m.DisplayName}
		if !m.ID.IsZero() {
			memberID := m.ID.String()
			out.Member.ID = &memberID
		}
	}
	for _, g := range t.Grants {
		out.Grants = append(out.Grants, testMappedRole{Project: g.ProjectKey, Role: g.Role, Groups: g.Groups, AllMembers: g.AllMembers})
	}
	return out
}

// fill sets in t what r holds.
func (r testResult) fill(t *identity.TestSignIn) error {
	t.Verdict = identity.Verdict{Outcome: identity.Outcome(r.Outcome), Code: r.Code, Provider: r.Provider}
	t.RequiredGroups, t.MatchedGroups, t.InstanceAdmin = r.RequiredGroups, r.MatchedGroups, r.InstanceAdmin
	if c := r.Claims; c != nil {
		t.Claims = &identity.VerifiedClaims{
			Subject: c.Subject, Email: c.Email, EmailVerified: c.EmailVerified, HostedDomain: c.HostedDomain, Name: c.Name,
			Groups: c.Groups, HasGroups: c.Groups != nil,
		}
	}
	if m := r.Member; m != nil {
		t.Verdict.Member = &identity.TestedMember{Email: m.Email, DisplayName: m.DisplayName}
		if m.ID != nil {
			var err error
			if t.Verdict.Member.ID, err = id.Parse[identity.Member](*m.ID); err != nil {
				return err
			}
		}
	}
	for _, g := range r.Grants {
		t.Grants = append(t.Grants, identity.MappedRole{ProjectKey: g.Project, Role: g.Role, Groups: g.Groups, AllMembers: g.AllMembers})
	}
	return nil
}

// CreateTestSignIn stores the result of a test sign-in.
func (s *Store) CreateTestSignIn(ctx context.Context, t identity.TestSignIn) error {
	result, err := json.Marshal(testResultOf(t))
	if err == nil {
		_, err = s.db(ctx).Exec(ctx, `
			INSERT INTO sso_test_results (id, provider_id, member_id, result, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6)`,
			t.ID.Bytes(), t.Provider.Bytes(), t.StartedBy.Bytes(), result, t.CreatedAt, t.ExpiresAt)
	}
	if err != nil {
		return fmt.Errorf("storing the result of a test sign-in: %w", err)
	}
	return nil
}

// TestSignIn returns the result of a test of provider; ErrNotFound when there
// is none.
func (s *Store) TestSignIn(ctx context.Context, provider identity.ProviderID, test identity.TestSignInID) (identity.TestSignIn, error) {
	t := identity.TestSignIn{ID: test, Provider: provider}
	var (
		member [16]byte
		raw    []byte
		result testResult
	)
	err := s.db(ctx).QueryRow(ctx, `
		SELECT member_id, result, created_at, expires_at FROM sso_test_results WHERE id = $1 AND provider_id = $2`,
		test.Bytes(), provider.Bytes()).Scan(&member, &raw, &t.CreatedAt, &t.ExpiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return t, appidentity.ErrNotFound
	}
	if err == nil {
		err = json.Unmarshal(raw, &result)
	}
	if err == nil {
		err = result.fill(&t)
	}
	if err != nil {
		return t, fmt.Errorf("reading the result of a test sign-in: %w", err)
	}
	t.StartedBy = id.FromBytes[identity.Member](member)
	t.CreatedAt, t.ExpiresAt = t.CreatedAt.UTC(), t.ExpiresAt.UTC()
	return t, nil
}

// PurgeTestSignIns deletes at most limit results that expired at or before
// expiredBy.
func (s *Store) PurgeTestSignIns(ctx context.Context, expiredBy time.Time, limit int) (int, error) {
	tag, err := s.db(ctx).Exec(ctx, `
		DELETE FROM sso_test_results WHERE id IN (SELECT id FROM sso_test_results WHERE expires_at <= $1 LIMIT $2)`, expiredBy, limit)
	if err != nil {
		return 0, fmt.Errorf("purging the results of test sign-ins: %w", err)
	}
	return int(tag.RowsAffected()), nil
}
