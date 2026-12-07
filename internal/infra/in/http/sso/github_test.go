package sso_test

import (
	"fmt"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// createPreset adds an enabled provider of preset, which idp answers for, that
// links by email and provisions the people of example.com, with what change
// makes of it, and returns its slug.
func (e env) createPreset(t *testing.T, idp *testkit.FakeOAuth2, preset management.AuthProviderPreset, change func(*management.AuthProviderCreate)) string {
	t.Helper()
	body := management.AuthProviderCreate{
		Slug: slug(), Preset: &preset, DisplayName: string(preset), ClientId: &idp.ClientID, ClientSecret: &idp.ClientSecret,
		Domains: &[]string{"example.com"}, LinkByEmail: new(true), AutoProvision: new(true),
	}
	if change != nil {
		change(&body)
	}
	res, err := e.session(t).CreateAuthProviderWithResponse(t.Context(), body)
	if err != nil || res.JSON201 == nil || !res.JSON201.Enabled {
		t.Fatalf("creating the provider: %v, %d: %s", err, res.StatusCode(), res.Body)
	}
	return body.Slug
}

// at is how a browser is followed to idp and back.
func (e env) at(idp *testkit.FakeOAuth2) testkit.VisitOptions {
	o := e.opts()
	o.OAuth2 = idp
	return o
}

// gitHubSignIn signs the person of account in through slug, in a new browser.
func (e env) gitHubSignIn(t *testing.T, idp *testkit.FakeOAuth2, slug string, account testkit.GitHubAccount) (*testkit.Browser, testkit.Visit) {
	t.Helper()
	idp.NextGitHubAccount(account)
	b := testkit.NewBrowser(t, e.srv.URL)
	return b, e.signIn(t, b, slug, "", e.at(idp))
}

// gitHubAccount is an account of its own whose only address is email,
// verified.
func gitHubAccount(email string) testkit.GitHubAccount {
	return testkit.GitHubAccount{ID: rand.Int64N(1 << 60), Emails: []testkit.GitHubEmail{{Email: email, Primary: true, Verified: true}}} //nolint:gosec // an identifier, not a secret
}

func TestGitHubSignsAPersonInByTheVerifiedAddressInTheDomains(t *testing.T) {
	idp := testkit.StartFakeGitHub(t)
	e := start(t, testkit.WithProviderFeatures(), testkit.WithFakeOAuth2(idp))
	slug := e.createPreset(t, idp, management.AuthProviderPresetGithub, nil)
	work := uniqueEmail()
	personal := personalAddress(work)
	account := testkit.GitHubAccount{ID: 9007199254740993, Emails: []testkit.GitHubEmail{
		{Email: personal, Primary: true, Verified: true}, {Email: work, Verified: true},
	}}

	b, v := e.gitHubSignIn(t, idp, slug, account)
	wantSignedInAs(t, b, v, work)
	if name := signedIn(t, b).Member.DisplayName; name != "Ada Lovelace" {
		t.Errorf("the member is called %q", name)
	}
	if got := e.audited(t, "identity.linked", "member_email", work); len(got) != 1 || got[0]["subject"] != "9007199254740993" {
		t.Errorf("identity.linked = %v, want the account's numeric id as the subject", got)
	}
	if q := idp.Authorized(); q.Get("scope") != "read:user user:email read:org" || q.Get("redirect_uri") != publicURL+"/sso/"+slug+"/callback" {
		t.Errorf("GitHub was asked for %v", q)
	}

	// The account is known by its id once linked, whatever its addresses.
	account.Emails = account.Emails[:1]
	b, v = e.gitHubSignIn(t, idp, slug, account)
	wantSignedInAs(t, b, v, work)

	b, v = e.gitHubSignIn(t, idp, slug, gitHubAccount(personal))
	wantEmailRefused(t, v, b, personal)
}

func TestGitHubVouchesForNoUnverifiedAddress(t *testing.T) {
	idp := testkit.StartFakeGitHub(t)
	e := start(t, testkit.WithProviderFeatures(), testkit.WithFakeOAuth2(idp))
	strict := e.createPreset(t, idp, management.AuthProviderPresetGithub, nil)
	// Not even where the provider asks for no verified email: the preset takes
	// no other address.
	lax := e.createPreset(t, idp, management.AuthProviderPresetGithub, func(b *management.AuthProviderCreate) { b.RequireVerifiedEmail = new(false) })
	held := testkit.NewMember(t, e.pool, testkit.WithEmail(uniqueEmail()))
	for _, slug := range []string{strict, lax} {
		account := gitHubAccount(held.Email)
		account.Emails[0].Verified = false
		b, v := e.gitHubSignIn(t, idp, slug, account)
		wantError(t, v, b, "member_not_found")
	}
}

func TestGitHubOrganizationsAndTeamsAdmitAndGrant(t *testing.T) {
	idp := testkit.StartFakeGitHub(t)
	e := start(t, testkit.WithProviderFeatures(), testkit.WithFakeOAuth2(idp))
	slug := e.createPreset(t, idp, management.AuthProviderPresetGithub, func(b *management.AuthProviderCreate) { b.RequiredGroups = &[]string{"acme"} })
	project := e.project(t)
	e.mapGroups(t, slug, projectMapping("acme/backend", project, "developer"))
	account := gitHubAccount(uniqueEmail())
	account.Organizations, account.Teams = []string{"home", "acme"}, []string{"acme/frontend", "acme/backend"}

	b, v := e.gitHubSignIn(t, idp, slug, account)
	wantSignedInAs(t, b, v, account.Emails[0].Email)
	member := signedIn(t, b).Member.Id
	e.wantGrants(t, project, member, management.GrantSourceSso, slug, "developer")

	// Leaving the team takes the role away, leaving the organization the way in.
	account.Teams = account.Teams[:1]
	b, v = e.gitHubSignIn(t, idp, slug, account)
	wantSignedInAs(t, b, v, account.Emails[0].Email)
	e.wantGrants(t, project, member, management.GrantSourceSso, slug)

	account.Organizations, account.Teams = account.Organizations[:1], nil
	b, v = e.gitHubSignIn(t, idp, slug, account)
	wantError(t, v, b, "group_not_allowed")
}

func TestGitHubListsAreReadPageByPageUpToAHundred(t *testing.T) {
	idp := testkit.StartFakeGitHub(t)
	idp.ServePagesOf(30)
	e := start(t, testkit.WithProviderFeatures(), testkit.WithFakeOAuth2(idp))
	account := gitHubAccount(uniqueEmail())
	for i := 1; i <= 120; i++ {
		account.Organizations = append(account.Organizations, fmt.Sprintf("org-%d", i))
		account.Teams = append(account.Teams, fmt.Sprintf("acme/team-%d", i))
	}
	for group, admitted := range map[string]bool{"org-1": true, "org-100": true, "org-101": false, "acme/team-100": true, "acme/team-101": false} {
		slug := e.createPreset(t, idp, management.AuthProviderPresetGithub, func(b *management.AuthProviderCreate) { b.RequiredGroups = &[]string{group} })
		b, v := e.gitHubSignIn(t, idp, slug, account)
		if admitted {
			wantSignedInAs(t, b, v, account.Emails[0].Email)
		} else {
			wantError(t, v, b, "group_not_allowed")
		}
	}
}

// A list GitHub does not answer is not an empty one: a member would keep or
// lose access by an outage, and one outside a required organization could not
// be told from one inside it.
func TestAGitHubAccountWhoseListsCannotBeReadIsRefused(t *testing.T) {
	const jsonType = "application/json"
	idp := testkit.StartFakeGitHub(t)
	e := start(t, testkit.WithProviderFeatures(), testkit.WithFakeOAuth2(idp))
	slug := e.createPreset(t, idp, management.AuthProviderPresetGithub, nil)
	project := e.project(t)
	e.mapGroups(t, slug, projectMapping("acme", project, "developer"))
	account := gitHubAccount(uniqueEmail())
	account.Organizations = []string{"acme"}
	b, v := e.gitHubSignIn(t, idp, slug, account)
	wantSignedInAs(t, b, v, account.Emails[0].Email)
	member := signedIn(t, b).Member.Id

	elsewhere := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("the access token was taken to another host")
	}))
	t.Cleanup(elsewhere.Close)
	next := func(link string) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Link", link)
			testkit.OAuth2Answer(http.StatusOK, jsonType, `[]`)(w, nil)
		}
	}
	for path, answers := range map[string]map[string]http.HandlerFunc{
		testkit.GitHubEmails: {
			"an error":                          testkit.OAuth2Answer(http.StatusNotFound, jsonType, `{"message":"Not Found"}`),
			"an object":                         testkit.OAuth2Answer(http.StatusOK, jsonType, `{"email":"ada@example.com","verified":true}`),
			"a verification that is no boolean": testkit.OAuth2Answer(http.StatusOK, jsonType, `[{"email":"ada@example.com","verified":"true"}]`),
			"one without an email":              testkit.OAuth2Answer(http.StatusOK, jsonType, `[{"primary":true,"verified":true}]`),
			"one that is null":                  testkit.OAuth2Answer(http.StatusOK, jsonType, `[null]`),
		},
		testkit.GitHubOrganizations: {
			"an error":                    testkit.OAuth2Answer(http.StatusForbidden, jsonType, `{"message":"You need at least read:org scope"}`),
			"an outage":                   testkit.OAuth2Answer(http.StatusBadGateway, "text/html", `<html>Unicorn!</html>`),
			"null":                        testkit.OAuth2Answer(http.StatusOK, jsonType, `null`),
			"one without a login":         testkit.OAuth2Answer(http.StatusOK, jsonType, `[{"id":1}]`),
			"a next page on another host": next("<" + elsewhere.URL + `/user/orgs?page=2>; rel="next"`),
			"a next page over plain http": next(`<http://api.github.com/user/orgs?page=2>; rel="next"`),
			"a next page without end": func() http.HandlerFunc {
				var again http.HandlerFunc
				again = func(w http.ResponseWriter, r *http.Request) {
					idp.AnswerNextList(testkit.GitHubOrganizations, again)
					next(`<https://api.github.com/user/orgs?page=2>; rel="next"`)(w, r)
				}
				return again
			}(),
		},
		testkit.GitHubTeams: {
			"an error":                    testkit.OAuth2Answer(http.StatusInternalServerError, jsonType, `[]`),
			"one without an organization": testkit.OAuth2Answer(http.StatusOK, jsonType, `[{"slug":"backend"}]`),
			"one without a slug":          testkit.OAuth2Answer(http.StatusOK, jsonType, `[{"organization":{"login":"acme"}}]`),
		},
	} {
		for name, answer := range answers {
			t.Run(path+": "+name, func(t *testing.T) {
				idp.AnswerNextList(path, answer)
				b, v := e.gitHubSignIn(t, idp, slug, account)
				idp.AnswerNextList(path, nil)
				wantError(t, v, b, "idp_error")
				e.wantGrants(t, project, member, management.GrantSourceSso, slug, "developer")
			})
		}
	}
}

func TestGitHubIsAskedToHaveThePersonChooseTheirAccountToReauthenticate(t *testing.T) {
	idp := testkit.StartFakeGitHub(t)
	c := testkit.Clock()
	e := start(t, testkit.WithProviderFeatures(), testkit.WithClock(c), testkit.WithFakeOAuth2(idp))
	slug := e.createPreset(t, idp, management.AuthProviderPresetGithub, nil)
	account := gitHubAccount(uniqueEmail())
	b, v := e.gitHubSignIn(t, idp, slug, account)
	wantSignedInAs(t, b, v, account.Emails[0].Email)
	if q := idp.Authorized(); q.Has("prompt") {
		t.Errorf("a sign-in asked with prompt %q", q.Get("prompt"))
	}
	c.Advance(20 * time.Minute)

	idp.NextGitHubAccount(account)
	wantSettings(t, b.Visit(t, e.reauthenticateURL(slug, ""), e.at(idp)), "")
	if got := authenticatedAt(t, b); !got.Equal(c.Now()) {
		t.Errorf("authenticated_at = %v, want %v", got, c.Now())
	}
	if q := idp.Authorized(); q.Get("prompt") != "select_account" {
		t.Errorf("GitHub was asked with prompt %q, want select_account, the only one it knows", q.Get("prompt"))
	}
}

func TestARefusedGitHubCodeFailsTheSignIn(t *testing.T) {
	idp := testkit.StartFakeGitHub(t)
	e := start(t, testkit.WithProviderFeatures(), testkit.WithFakeOAuth2(idp))
	slug := e.createPreset(t, idp, management.AuthProviderPresetGithub, func(b *management.AuthProviderCreate) { b.ClientSecret = new("another-client-secret") })
	b, v := e.gitHubSignIn(t, idp, slug, gitHubAccount(uniqueEmail()))
	wantError(t, v, b, "sso_failed")
}
