package sso_test

import (
	"crypto/rand"
	"slices"
	"strings"
	"testing"

	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/testkit"
)

func TestAMaskLinksAndProvisionsTheSubdomainsItCovers(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	company := strings.ToLower(rand.Text()[:10]) + ".example"
	slug := e.forged(t, idp, func(p *provider) { p.domains, p.linkByEmail = []string{"*." + company}, true })

	provisioned := "ada@a.b." + company
	idp.NextClaims(map[string]any{"sub": "sub-ada-" + company, "email": provisioned, "email_verified": true})
	b := testkit.NewBrowser(t, e.srv.URL)
	e.signIn(t, b, slug, "", e.opts())
	if me := signedIn(t, b); me == nil || me.Member == nil || me.Member.Email != provisioned {
		t.Errorf("an address the mask covers signed in as %+v", me)
	}

	bob := testkit.NewMember(t, e.pool, testkit.WithEmail("bob@dev."+company))
	idp.NextClaims(map[string]any{"sub": "sub-bob-" + company, "email": bob.Email, "email_verified": true})
	b = testkit.NewBrowser(t, e.srv.URL)
	e.signIn(t, b, slug, "", e.opts())
	if me := signedIn(t, b); me == nil || me.Member == nil || me.Member.Email != bob.Email {
		t.Errorf("the member holding a covered address signed in as %+v", me)
	}

	for _, outside := range []string{"eve@" + company, "eve@x" + company} {
		idp.NextClaims(map[string]any{"sub": "sub-" + outside, "email": outside, "email_verified": true})
		b = testkit.NewBrowser(t, e.srv.URL)
		wantError(t, e.signIn(t, b, slug, "", e.opts()), b, "member_not_found")
		if n := e.memberCount(t, outside); n != 0 {
			t.Errorf("%d members hold %s, which the mask does not cover", n, outside)
		}
	}
}

func TestAProviderTellsItsMembersAndItsLastSignIn(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	used, unused := e.forged(t, idp, nil), e.forged(t, idp, nil)
	_, ada := e.provisionedMember(t, idp, used, "ada-"+used)
	e.provisionedMember(t, idp, used, "bob-"+used)
	// A second identity of one member at the provider makes no second member.
	e.link(t, idp, ada, used, "ada-again-"+used, nil)
	last := identityAt(t, methodsOf(t, ada), used).LastSignInAt

	list, err := e.admin.ListAuthProvidersWithResponse(t.Context())
	if err != nil || list.JSON200 == nil {
		t.Fatalf("GET /instance/auth-providers = %v, %v", list.StatusCode(), err)
	}
	listed := func(slug string) management.AuthProvider {
		return list.JSON200.Items[slices.IndexFunc(list.JSON200.Items, func(p management.AuthProvider) bool { return p.Slug == slug })]
	}
	one, err := e.admin.GetAuthProviderWithResponse(t.Context(), used)
	if err != nil || one.JSON200 == nil {
		t.Fatalf("GET provider = %v, %v", one.StatusCode(), err)
	}
	off, err := e.admin.DisableAuthProviderWithResponse(t.Context(), used)
	if err != nil || off.JSON200 == nil {
		t.Fatalf("disabling = %v, %v", off.StatusCode(), err)
	}
	for name, p := range map[string]management.AuthProvider{"listed": listed(used), "read": *one.JSON200, "disabled": *off.JSON200} {
		if p.MemberCount != 2 || p.LastSignInAt == nil || last == nil || p.LastSignInAt.Before(*last) {
			t.Errorf("%s: %d members, last sign-in %v; want 2, %v or later", name, p.MemberCount, p.LastSignInAt, last)
		}
	}
	if p := listed(unused); p.MemberCount != 0 || p.LastSignInAt != nil {
		t.Errorf("a provider nobody used: %d members, last sign-in %v", p.MemberCount, p.LastSignInAt)
	}
}
