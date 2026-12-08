package identity_test

import (
	"crypto/rand"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/identity"
	"github.com/azverinus/flagnetic/internal/domain/workspace"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

func TestATestIsTakenByAProviderThatSignsNobodyInUnlessItsFeatureIsOff(t *testing.T) {
	disabled := identity.Provider{Kind: identity.KindOAuth2}
	on := identity.FeaturesOn{identity.FeatureOAuth2}
	for _, intent := range []identity.Intent{identity.IntentLogin, identity.IntentLink, identity.IntentReauthenticate} {
		if disabled.Takes(intent, on) {
			t.Errorf("a disabled provider takes %s", intent)
		}
	}
	if !disabled.Takes(identity.IntentTest, on) {
		t.Error("a disabled provider takes no test")
	}
	enabled := disabled
	enabled.Enabled = true
	if !enabled.Takes(identity.IntentLogin, on) || enabled.Takes(identity.IntentTest, nil) || enabled.Takes(identity.IntentLogin, nil) {
		t.Error("an enabled provider takes a sign-in with its feature on, and nothing with it off")
	}
}

func TestATestSignInNeedsTheConnectionAndNotTheDomains(t *testing.T) {
	oidc := func(change func(*identity.Provider)) identity.Provider {
		p := identity.Provider{Kind: identity.KindOIDC, OIDC: &identity.OIDC{Issuer: "https://idp.example", ClientID: "c", SealedClientSecret: "s"}}
		change(&p)
		return p
	}
	for name, tc := range map[string]struct {
		p       identity.Provider
		missing []string
	}{
		"connected without domains": {oidc(func(*identity.Provider) {}), nil},
		"no secret":                 {oidc(func(p *identity.Provider) { p.OIDC.SealedClientSecret = "" }), []string{"client_secret", "domains"}},
		"no client, with domains": {oidc(func(p *identity.Provider) {
			p.OIDC.ClientID, p.Domains = "", []string{"acme.com"}
		}), []string{"client_id"}},
		"SAML with metadata":    {identity.Provider{Kind: identity.KindSAML, SAML: &identity.SAML{IDP: identity.IDPMetadata{EntityID: "e"}}}, nil},
		"SAML without metadata": {identity.Provider{Kind: identity.KindSAML, SAML: &identity.SAML{}}, []string{"idp_metadata", "domains"}},
	} {
		t.Run(name, func(t *testing.T) {
			err := tc.p.CheckConnected()
			if tc.missing == nil {
				if err != nil {
					t.Errorf("refused: %v", err)
				}
				return
			}
			e, ok := apperrors.From(err)
			if !ok || e.Code != "provider_incomplete" || !reflect.DeepEqual(e.Extensions["missing"], tc.missing) {
				t.Errorf("refusal = %v %+v, want provider_incomplete missing %v", err, e, tc.missing)
			}
		})
	}
}

func TestATestAttemptReturnsToTheProvidersPageInTheSessionThatStartedIt(t *testing.T) {
	c := clock.NewFake(time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC))
	ids := id.NewSource(c)
	member, session := id.New[identity.Member](ids), id.New[identity.Session](ids)
	a := identity.NewTestAttempt(id.New[identity.Attempt](ids), identity.Provider{ID: id.New[identity.Provider](ids), Slug: "acme"},
		member, session, "", identity.NewSecrets(rand.Reader), c.Now())
	if a.Intent != identity.IntentTest || a.Member != member || a.Session != session || a.ReturnTo != "/admin/auth-providers/acme" {
		t.Errorf("attempt = %+v", a)
	}

	failed := identity.NewFailedTestSignIn(id.New[identity.TestSignIn](ids), a, "idp_error", c.Now())
	if failed.StartedBy != member || failed.Provider != a.Provider || failed.Claims != nil ||
		failed.Verdict != (identity.Verdict{Outcome: identity.OutcomeRefuse, Code: "idp_error"}) {
		t.Errorf("a test that failed = %+v", failed)
	}
	if got, want := a.TestPage(failed.ID), "/admin/auth-providers/acme?test="+failed.ID.String(); got != want {
		t.Errorf("the browser returns to %s, want %s", got, want)
	}
	if !failed.Readable(member, c.Now().Add(identity.TestSignInLifetime-time.Second)) {
		t.Error("the result is gone before its time")
	}
	if failed.Readable(member, c.Now().Add(identity.TestSignInLifetime)) || failed.Readable(id.New[identity.Member](ids), c.Now()) {
		t.Error("the result is read late, or by somebody else")
	}
}

func TestEveryWayInHasItsOutcome(t *testing.T) {
	for action, want := range map[identity.ResolveAction]identity.Outcome{
		identity.SignInLinked: identity.OutcomeSignIn, identity.LinkByEmail: identity.OutcomeLink, identity.LinkProvisioned: identity.OutcomeLink,
		identity.Provision: identity.OutcomeProvision, identity.ActivateInvited: identity.OutcomeActivateInvitation,
		identity.ActivateLinked: identity.OutcomeActivateInvitation, 0: identity.OutcomeRefuse,
	} {
		if got := action.Outcome(); got != want {
			t.Errorf("outcome of %d = %s, want %s", action, got, want)
		}
	}
}

func TestTheRequiredGroupsMatchedAreThoseClaimed(t *testing.T) {
	p := identity.Provider{RequiredGroups: []string{"eng", "ops", "qa"}}
	got := p.MatchedGroups(identity.VerifiedClaims{HasGroups: true, Groups: []string{"qa", "Ops", "eng", "all"}})
	if !slices.Equal(got, []string{"eng", "qa"}) {
		t.Errorf("matched = %v", got)
	}
	if got = p.MatchedGroups(identity.VerifiedClaims{}); len(got) != 0 {
		t.Errorf("matched without a claim = %v", got)
	}
}

func TestMappedRolesSayWhatGivesThem(t *testing.T) {
	ids := id.NewSource(clock.System{})
	shop, docs := id.New[workspace.Project](ids), id.New[workspace.Project](ids)
	mappings := []identity.GroupMapping{
		{Group: "eng", Project: shop, ProjectKey: "shop", Role: "developer"},
		{AllMembers: true, Project: docs, ProjectKey: "docs", Role: "viewer"},
		{Group: "all", Project: docs, ProjectKey: "docs", Role: "viewer"},
		{Group: "leads", Project: docs, ProjectKey: "docs", Role: "viewer"},
		{Group: "sales", Project: shop, ProjectKey: "shop", Role: "viewer"},
		{Group: "eng", InstanceAdmin: true},
	}
	person := identity.Membership{Known: true, Groups: []string{"eng", "all", "leads"}}
	want := []identity.MappedRole{
		{ProjectKey: "shop", Role: "developer", Groups: []string{"eng"}},
		{ProjectKey: "docs", Role: "viewer", Groups: []string{"all", "leads"}, AllMembers: true},
	}
	got := identity.MappedRoles(mappings, person)
	if !reflect.DeepEqual(got, want) {
		t.Errorf("roles = %+v, want %+v", got, want)
	}
	if grants := identity.Entitle(mappings, person).Grants; len(grants) != len(got) {
		t.Errorf("%d roles explained, %d granted", len(got), len(grants))
	}
	if got = identity.MappedRoles(mappings, identity.Membership{}); len(got) != 0 {
		t.Errorf("roles of a person the provider does not know = %+v", got)
	}
}
