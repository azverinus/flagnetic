package sso_test

import (
	"context"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/infra/in/http/scim"
	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	pgidentity "github.com/azverinus/flagnetic/internal/infra/out/postgres/identity"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// wantGroupRefused fails unless v ended on page with group_not_allowed, naming
// the provider slug.
func wantGroupRefused(t *testing.T, v testkit.Visit, page, slug string) {
	t.Helper()
	if v.URL.Path != page || v.Query("error") != "group_not_allowed" || v.Query("provider") != slug {
		t.Errorf("the visit ended at %s, want %s with error=group_not_allowed and provider=%s", v.URL, page, slug)
	}
}

func requiring(groups ...string) func(*provider) {
	return func(p *provider) { p.requiredGroups = groups }
}

func TestALinkedMemberWhoLeavesTheRequiredGroupIsRefusedAtTheirNextSignIn(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, requiring("eng", "ops"))
	email := uniqueEmail()
	open := e.forgedPerson(t, idp, slug, email, map[string]any{"groups": []string{"ops", "all"}})

	idp.NextClaims(map[string]any{"sub": "sub-" + email, "email": email, "groups": []string{"all"}})
	b := testkit.NewBrowser(t, e.srv.URL)
	v := e.signIn(t, b, slug, "", e.opts())

	wantError(t, v, b, "group_not_allowed")
	wantGroupRefused(t, v, "/sign-in", slug)
	if me := signedIn(t, open); me == nil || me.Member == nil || me.Member.Email != email {
		t.Errorf("the session already open is %+v, want it left alone", me)
	}
	failed := e.audited(t, "auth.sign_in_failed", "email", email)
	if len(failed) != 1 || failed[0]["reason"] != "group_not_allowed" || failed[0]["provider"] != slug || failed[0]["method"] != "oidc" {
		t.Errorf("auth.sign_in_failed = %v, want one with the reason group_not_allowed", failed)
	}
	if testkit.Metric(t, e.srv.Scrape(t), `flagnetic_sso_sign_ins_total{kind="oidc",result="group_not_allowed"}`) != 1 {
		t.Error("flagnetic_sso_sign_ins_total{result=group_not_allowed} is not 1")
	}

	// Back in a required group, they are let in again.
	e.forgedPerson(t, idp, slug, email, map[string]any{"groups": []string{"eng"}})
}

// A groups claim the provider does not send, or sends as anything but a list
// of strings, admits nobody: otherwise an identity provider that stopped
// sending it would let everybody in.
func TestASignInWithoutAUsableGroupsClaimIsRefusedWhereGroupsAreRequired(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, requiring("eng"))
	for name, groups := range map[string]any{
		"no claim": nil, "a single string": "eng", "a list holding another type": []any{"eng", 1}, "an empty list": []string{},
		"another case": []string{"Eng"},
	} {
		t.Run(name, func(t *testing.T) {
			email := uniqueEmail()
			idp.NextClaims(map[string]any{"email": email, "sub": "sub-" + email, "groups": groups})
			b := testkit.NewBrowser(t, e.srv.URL)
			v := e.signIn(t, b, slug, "", e.opts())
			wantError(t, v, b, "group_not_allowed")
			wantGroupRefused(t, v, "/sign-in", slug)
			if n := e.memberCount(t, email); n != 0 {
				t.Errorf("%d members provisioned for a person who was refused", n)
			}
		})
	}
}

func TestASAMLSignInWithoutTheRequiredGroupIsRefused(t *testing.T) {
	idp := testkit.StartForgingSAMLIDP(t)
	e := start(t)
	p := e.createSAML(t, idp, func(b *management.AuthProviderCreate) { b.RequiredGroups = &[]string{"eng"} })
	person := samlPerson(uniqueEmail())

	b, v := e.samlSignIn(t, idp, p.Slug, "", person)
	wantError(t, v, b, "group_not_allowed")
	wantGroupRefused(t, v, "/sign-in", p.Slug)

	person.Attributes["groups"] = []string{"ops", "eng"}
	if b, v = e.samlSignIn(t, idp, p.Slug, "", person); signedIn(t, b) == nil {
		t.Errorf("a person in the required group ended at %s", v.URL)
	}
}

func TestLinkingAPersonOutsideTheRequiredGroupsLinksNothing(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, requiring("eng"))
	m := e.passwordMember(t)
	person := func(groups ...string) map[string]any {
		return map[string]any{"email": uniqueEmail(), "sub": "sub-" + m.Email, "groups": groups}
	}

	wantGroupRefused(t, e.linkClaiming(t, idp, m.b, slug, person("ops"), nil), "/settings", slug)
	if got := methodsOf(t, m.b).Identities; len(got) != 0 {
		t.Errorf("linked %+v, want nothing", got)
	}
	if signedIn(t, m.b) == nil {
		t.Error("a refused link ended the member's session")
	}

	wantSettings(t, e.linkClaiming(t, idp, m.b, slug, person("eng"), nil), "")
	identityAt(t, methodsOf(t, m.b), slug)
	// The identity held already does not stand in for the group.
	wantGroupRefused(t, e.linkClaiming(t, idp, m.b, slug, person("ops"), nil), "/settings", slug)
}

func TestAMemberOutsideTheRequiredGroupsDoesNotReauthenticate(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	c := testkit.Clock()
	e := start(t, testkit.WithClock(c))
	slug := e.forged(t, idp, requiring("eng"))
	m := e.passwordMember(t)
	subject := "sub-" + m.Email
	e.linkClaiming(t, idp, m.b, slug, map[string]any{"email": uniqueEmail(), "sub": subject, "groups": []string{"eng"}}, nil)
	proved := authenticatedAt(t, m.b)
	c.Advance(20 * time.Minute)

	for name, claims := range map[string]map[string]any{"another group": {"groups": []string{"ops"}}, "no groups claim": nil} {
		t.Run(name, func(t *testing.T) {
			wantGroupRefused(t, e.reauthenticate(t, idp, m.b, slug, subject, claims), "/settings", slug)
			e.wantUnproved(t, m, proved)
		})
	}

	wantSettings(t, e.reauthenticate(t, idp, m.b, slug, subject, map[string]any{"groups": []string{"eng"}}), "")
	if got := authenticatedAt(t, m.b); !got.Equal(c.Now()) {
		t.Errorf("authenticated_at = %v, want %v", got, c.Now())
	}
}

// The directory decides whom it provisions, so SCIM is not asked for groups;
// the member it made still signs in only with a required one.
func TestSCIMProvisionsAMemberWhateverGroupsAreRequired(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, requiring("eng"))
	address := uniqueEmail()
	created, err := e.scimClient(t, slug).CreateUserWithApplicationScimPlusJSONBodyWithResponse(t.Context(),
		scim.User{UserName: &address, ExternalId: ptr("sub-" + address)})
	if err != nil || created.ApplicationscimJSON201 == nil {
		t.Fatalf("provisioning: %v, %d: %s", err, created.StatusCode(), created.Body)
	}

	idp.NextClaims(map[string]any{"email": address, "sub": "sub-" + address})
	b := testkit.NewBrowser(t, e.srv.URL)
	wantError(t, e.signIn(t, b, slug, "", e.opts()), b, "group_not_allowed")
	if failed := e.audited(t, "auth.sign_in_failed", "email", address); len(failed) != 1 || failed[0]["reason"] != "group_not_allowed" {
		t.Errorf("auth.sign_in_failed = %v, want one with the reason group_not_allowed", failed)
	}
	e.forgedPerson(t, idp, slug, address, map[string]any{"groups": []string{"eng"}})
}

// visitWhileRequiring visits completion in b while an edit under way requires
// the group of slug, and returns where the visit ends once the edit is made.
func (e env) visitWhileRequiring(t *testing.T, b *testkit.Browser, completion *url.URL, slug, group string) testkit.Visit {
	t.Helper()
	if !strings.HasPrefix(completion.Path, "/sso/complete/") {
		t.Fatalf("the visit reached %s before completing", completion)
	}
	var (
		wg   sync.WaitGroup
		done testkit.Visit
	)
	err := postgres.NewTransactor(e.pool).Within(t.Context(), func(ctx context.Context) error {
		store := pgidentity.NewStore(e.pool)
		p, err := store.LockProvider(ctx, slug)
		if err != nil {
			return err
		}
		wg.Go(func() { done = b.Visit(t, completion.String(), e.opts()) })
		// The completion reads the provider as it was and waits for its lock.
		testkit.WaitForLockWaits(t, e.pool, 1)
		p.RequiredGroups, p.Version = []string{group}, p.Version+1
		return store.UpdateProvider(ctx, p)
	})
	wg.Wait()
	if err != nil {
		t.Fatalf("the edit of the provider: %v", err)
	}
	return done
}

// A sign-in waits for an edit of its provider that is under way, and is then
// held to the groups the edit requires.
func TestASignInCompletedWhileAGroupIsRequiredIsHeldToIt(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	email := uniqueEmail()
	idp.NextClaims(map[string]any{"email": email, "groups": []string{"ops"}})
	b := testkit.NewBrowser(t, e.srv.URL)
	o := e.opts()
	o.Stop = func(u *url.URL) bool { return strings.HasPrefix(u.Path, "/sso/complete/") }
	held := e.signIn(t, b, slug, "", o)

	wantError(t, e.visitWhileRequiring(t, b, held.URL, slug, "eng"), b, "group_not_allowed")
	if n := e.memberCount(t, email); n != 0 {
		t.Errorf("%d members provisioned for a person who was refused", n)
	}
}

// So does a link: an identity linked past the edit would be one the provider
// does not admit.
func TestALinkCompletedWhileAGroupIsRequiredIsHeldToIt(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	m := e.passwordMember(t)
	idp.NextClaims(map[string]any{"email": uniqueEmail(), "sub": "sub-" + m.Email, "groups": []string{"ops"}})
	res, err := m.b.LinkMyIdentityWithResponse(t.Context(), slug, management.IdentityLinkStart{})
	if err != nil || res.JSON200 == nil {
		t.Fatalf("starting the link = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	o := e.opts()
	o.Stop = func(u *url.URL) bool { return strings.HasPrefix(u.Path, "/sso/complete/") }
	held := m.b.Visit(t, res.JSON200.StartUrl, o)

	wantGroupRefused(t, e.visitWhileRequiring(t, m.b, held.URL, slug, "eng"), "/settings", slug)
	if got := methodsOf(t, m.b).Identities; len(got) != 0 {
		t.Errorf("linked %+v, want nothing", got)
	}
}

// Whoever is outside the required groups learns only that: not whether a
// member is deactivated, nor that their address would have been refused too.
func TestTheRequiredGroupsAreJudgedBeforeWhoThePersonIs(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, requiring("eng"))
	deactivated := uniqueEmail()
	b := e.forgedPerson(t, idp, slug, deactivated, map[string]any{"groups": []string{"eng"}})
	if res, err := e.admin.DeactivateMemberWithResponse(t.Context(), idOf(t, b).String()); err != nil || res.JSON200 == nil {
		t.Fatalf("deactivating = %v, %v", res.StatusCode(), err)
	}
	for _, tc := range []struct{ name, email, inGroup string }{
		{"a deactivated member", deactivated, "member_deactivated"},
		{"an address outside the domains", strings.Replace(uniqueEmail(), "@example.com", "@example.org", 1), "email_not_allowed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for code, groups := range map[string][]string{"group_not_allowed": {"ops"}, tc.inGroup: {"eng"}} {
				idp.NextClaims(map[string]any{"sub": "sub-" + tc.email, "email": tc.email, "groups": groups})
				b := testkit.NewBrowser(t, e.srv.URL)
				wantError(t, e.signIn(t, b, slug, "", e.opts()), b, code)
			}
		})
	}
}
