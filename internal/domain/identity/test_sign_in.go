package identity

import (
	"net/url"
	"slices"
	"time"

	"github.com/azverinus/flagnetic/internal/shared/id"
)

// TestSignInID identifies the result of a test sign-in.
type TestSignInID = id.Of[TestSignIn]

// TestSignInLifetime is how long the result of a test sign-in is kept: long
// enough to read it and compare it with the identity provider's settings,
// short because it holds what the identity provider says of a person.
const TestSignInLifetime = 10 * time.Minute

// Outcome is what a sign-in would have done with the person a test sign-in
// brought.
type Outcome string

// The outcomes.
const (
	OutcomeSignIn             Outcome = "sign_in"
	OutcomeLink               Outcome = "link"
	OutcomeProvision          Outcome = "provision"
	OutcomeActivateInvitation Outcome = "activate_invitation"
	OutcomeRefuse             Outcome = "refuse"
)

// Outcome returns what a is called in the result of a test sign-in; a
// resolution without an action refuses.
func (a ResolveAction) Outcome() Outcome {
	switch a {
	case SignInLinked:
		return OutcomeSignIn
	case LinkByEmail, LinkProvisioned:
		return OutcomeLink
	case Provision:
		return OutcomeProvision
	case ActivateInvited, ActivateLinked:
		return OutcomeActivateInvitation
	}
	return OutcomeRefuse
}

// TestedMember is the member a test sign-in concerns.
type TestedMember struct {
	// ID is zero for the member a sign-in would have created.
	ID          MemberID
	Email       string
	DisplayName string
}

// Verdict is what a sign-in would have done.
type Verdict struct {
	Outcome Outcome
	// Member is the member the person is, or would have become; nil when there
	// is none.
	Member *TestedMember
	// Code is what the sign-in page would have been told, for a refusal.
	Code string
	// Provider is the slug of the provider the domain of the person's email is
	// enforced to, when that is what refuses them.
	Provider string
}

// TestSignIn is the result of a test sign-in: what the identity provider said
// of the person, and what a sign-in would have done, none of which was done.
type TestSignIn struct {
	ID       TestSignInID
	Provider ProviderID
	// StartedBy is the instance admin who started the test, the only one who
	// reads it.
	StartedBy MemberID
	// Claims are nil when the test failed before there was a person to judge;
	// what follows from them is empty then.
	Claims  *VerifiedClaims
	Verdict Verdict
	// RequiredGroups are the provider's, MatchedGroups those of them the person
	// claims.
	RequiredGroups []string
	MatchedGroups  []string
	// Grants and InstanceAdmin are what the group mappings would have given.
	Grants        []MappedRole
	InstanceAdmin bool
	CreatedAt     time.Time
	ExpiresAt     time.Time
}

// NewTestSignIn returns the result, still without a verdict, of the test a,
// which ended at now.
func NewTestSignIn(testID TestSignInID, a Attempt, now time.Time) TestSignIn {
	return TestSignIn{ID: testID, Provider: a.Provider, StartedBy: a.Member, CreatedAt: now, ExpiresAt: now.Add(TestSignInLifetime)}
}

// NewFailedTestSignIn returns the result of the test a that failed at now with
// the code the sign-in page would be told, before there was a person to judge.
func NewFailedTestSignIn(testID TestSignInID, a Attempt, code string, now time.Time) TestSignIn {
	t := NewTestSignIn(testID, a, now)
	t.Verdict = Verdict{Outcome: OutcomeRefuse, Code: code}
	return t
}

// Readable reports whether member may read the result at now: only who started
// the test, and only until it expires.
func (t TestSignIn) Readable(member MemberID, now time.Time) bool {
	return t.StartedBy == member && now.Before(t.ExpiresAt)
}

// providerPages is where the console shows auth providers, one page each, under
// its slug.
const providerPages = "/admin/auth-providers/"

// NewTestAttempt returns the attempt a browser starts for member, an instance
// admin signed in in session, to try p at now. It returns to p's page in the
// console; requestID is the AuthnRequest's of a SAML provider, empty otherwise.
func NewTestAttempt(attemptID AttemptID, p Provider, member MemberID, session SessionID, requestID string, s Secrets, now time.Time) Attempt {
	return newBoundAttempt(IntentTest, attemptID, p.ID, member, session, providerPages+url.PathEscape(p.Slug), requestID, s, now)
}

// TestPage is where the browser of the test a goes to read its result.
func (a Attempt) TestPage(result TestSignInID) string {
	return a.ReturnTo + "?" + url.Values{"test": {result.String()}}.Encode()
}

// MatchedGroups returns those of p's required groups the person claims, in p's
// order, never nil.
func (p Provider) MatchedGroups(c VerifiedClaims) []string {
	out := []string{}
	for _, g := range p.RequiredGroups {
		if slices.Contains(c.Groups, g) {
			out = append(out, g)
		}
	}
	return out
}

// MappedRole is a role in a project and what gives it: the groups that map to
// it, or being a member of the provider at all.
type MappedRole struct {
	ProjectKey string
	Role       string
	Groups     []string
	AllMembers bool
}

// MappedRoles returns the grants Entitle makes of mappings for person, each
// once and in the same order, with what gives each; never nil.
func MappedRoles(mappings []GroupMapping, person Membership) []MappedRole {
	out := []MappedRole{}
	for _, m := range mappings {
		if m.InstanceAdmin || !m.matches(person) {
			continue
		}
		at := slices.IndexFunc(out, func(r MappedRole) bool { return r.ProjectKey == m.ProjectKey && r.Role == m.Role })
		if at < 0 {
			at = len(out)
			out = append(out, MappedRole{ProjectKey: m.ProjectKey, Role: m.Role, Groups: []string{}})
		}
		if m.AllMembers {
			out[at].AllMembers = true
		} else if !slices.Contains(out[at].Groups, m.Group) {
			out[at].Groups = append(out[at].Groups, m.Group)
		}
	}
	return out
}
