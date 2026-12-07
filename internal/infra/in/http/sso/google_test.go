package sso_test

import (
	"strings"
	"testing"

	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// createGoogle creates an enabled provider of the Google preset, which idp
// answers for, that links by email and provisions.
func (e env) createGoogle(t *testing.T, idp *testkit.ForgingIDP, domains ...string) string {
	t.Helper()
	body := management.AuthProviderCreate{
		Slug: slug(), Preset: new(management.AuthProviderPresetGoogle), DisplayName: "Google", ClientId: &idp.ClientID, ClientSecret: &idp.ClientSecret,
		Domains: &domains, LinkByEmail: new(true), AutoProvision: new(true),
	}
	res, err := e.session(t).CreateAuthProviderWithResponse(t.Context(), body)
	if err != nil || res.JSON201 == nil || !res.JSON201.Enabled {
		t.Fatalf("creating the provider: %v, %d: %s", err, res.StatusCode(), res.Body)
	}
	return body.Slug
}

func TestGoogleAdmitsByEmailOnlyWorkspaceAccountsOfTheProvidersDomains(t *testing.T) {
	idp := testkit.StartForgingGoogle(t)
	e := start(t, testkit.WithProviderFeatures(), testkit.WithForgedGoogle(idp))
	exact, mask := e.createGoogle(t, idp, "example.com"), e.createGoogle(t, idp, "*.example.com")
	for _, tc := range []struct {
		name, slug string
		// subdomain is put before example.com in the address.
		subdomain string
		// hostedDomain is the ID token's hd claim, nil for a token without one.
		hostedDomain any
		admitted     bool
	}{
		{name: "a Workspace account", slug: exact, hostedDomain: "example.com", admitted: true},
		{name: "a Workspace account of a subdomain a mask covers", slug: mask, subdomain: "dev.", hostedDomain: "dev.example.com", admitted: true},
		{name: "a Workspace account of the domain above the mask", slug: mask, subdomain: "dev.", hostedDomain: "example.com"},
		{name: "a personal account on a company address", slug: exact},
		{name: "an account of another organization's Workspace", slug: exact, hostedDomain: "example.org"},
		{name: "a hosted domain that is not a string", slug: exact, hostedDomain: []string{"example.com"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			signIn := func(email string) (testkit.Visit, *testkit.Browser) {
				t.Helper()
				idp.NextClaims(map[string]any{"sub": "sub-" + email, "email": email, "hd": tc.hostedDomain})
				b := testkit.NewBrowser(t, e.srv.URL)
				return e.signIn(t, b, tc.slug, "", e.opts()), b
			}
			address := func() string { return strings.Replace(uniqueEmail(), "@", "@"+tc.subdomain, 1) }
			nobodys := address()
			member := testkit.NewMember(t, e.pool, testkit.WithEmail(address()))

			for _, email := range []string{nobodys, member.Email} {
				v, b := signIn(email)
				if !tc.admitted {
					wantEmailRefused(t, v, b, email)
					if want := map[bool]int{true: 1}[email == member.Email]; e.memberCount(t, email) != want {
						t.Errorf("the members holding %s after the refusal are not %d", email, want)
					}
					continue
				}
				if me := signedIn(t, b); me == nil || me.Member == nil || me.Member.Email != email {
					t.Errorf("signing in as %s ended at %s as %+v", email, v.URL, me)
				}
			}
			// A refused person is not known to be the member whose address they
			// hold, so they fill no audit trail of theirs.
			if failed := e.auditedOf(t, "auth.sign_in_failed", member); len(failed) != 0 {
				t.Errorf("auth.sign_in_failed = %v, want none", failed)
			}
		})
	}
}

func TestAGoogleAccountLinkedAlreadySignsInWhateverItsWorkspace(t *testing.T) {
	idp := testkit.StartForgingGoogle(t)
	e := start(t, testkit.WithProviderFeatures(), testkit.WithForgedGoogle(idp))
	slug := e.createGoogle(t, idp, "example.com")
	signIn := func(claims map[string]any) (testkit.Visit, *testkit.Browser) {
		t.Helper()
		idp.NextClaims(claims)
		b := testkit.NewBrowser(t, e.srv.URL)
		return e.signIn(t, b, slug, "", e.opts()), b
	}
	email := uniqueEmail()
	work := map[string]any{"sub": "work-" + email, "email": email, "hd": "example.com"}
	_, member := signIn(work)
	if signedIn(t, member) == nil {
		t.Fatal("the Workspace account did not sign in")
	}

	// Linking while signed in takes a personal account: the member proves it is
	// theirs, so no address or organization has to.
	personal := map[string]any{"sub": "personal-" + email, "email": uniqueEmail()}
	if v := e.linkClaiming(t, idp, member, slug, personal, nil); v.Query("error") != "" {
		t.Fatalf("linking a personal account ended at %s", v.URL)
	}

	delete(work, "hd")
	for name, claims := range map[string]map[string]any{"the account that left its Workspace": work, "the personal account": personal} {
		v, b := signIn(claims)
		if me := signedIn(t, b); me == nil || me.Member == nil || me.Member.Email != email {
			t.Errorf("signing in with %s ended at %s as %+v, want %s", name, v.URL, me, email)
		}
	}
}

func TestTheHostedDomainIsReadFromTheIDTokenAlone(t *testing.T) {
	idp := testkit.StartForgingGoogle(t)
	e := start(t, testkit.WithProviderFeatures(), testkit.WithForgedGoogle(idp))
	slug := e.createGoogle(t, idp, "example.com")
	email := uniqueEmail()
	idp.NextClaims(map[string]any{"sub": "sub-" + email, "email": nil})
	idp.NextUserInfo(map[string]any{"sub": "sub-" + email, "email": email, "email_verified": true, "hd": "example.com"})
	b := testkit.NewBrowser(t, e.srv.URL)
	v := e.signIn(t, b, slug, "", e.opts())
	wantEmailRefused(t, v, b, email)
}

func TestAPersonalGoogleAccountAcceptsTheInvitationOfItsAddress(t *testing.T) {
	idp := testkit.StartForgingGoogle(t)
	e := start(t, testkit.WithProviderFeatures(), testkit.WithForgedGoogle(idp))
	slug := e.createGoogle(t, idp, "example.com")
	email := uniqueEmail()
	_, invited := e.inviteTo(t, email, "", "")
	for _, attempt := range []string{"accepting the invitation", "signing in afterwards"} {
		idp.NextClaims(map[string]any{"sub": "personal-" + email, "email": email})
		b := testkit.NewBrowser(t, e.srv.URL)
		v := e.signIn(t, b, slug, "", e.opts())
		if me := signedIn(t, b); me == nil || me.Member == nil || me.Member.Id != invited.Id {
			t.Fatalf("%s ended at %s as %+v, want the invited member", attempt, v.URL, me)
		}
	}
	if got := e.statusOf(t, invited.Id); got != management.MemberStatusActive {
		t.Errorf("the invited member is %s, want active", got)
	}
}
