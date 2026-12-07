package sso_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// createOAuth2 adds idp as an auth provider that provisions the people of
// example.com, with what change makes of it, and returns its slug.
func (e env) createOAuth2(t *testing.T, idp *testkit.FakeOAuth2, change func(*management.AuthProviderCreate)) string {
	t.Helper()
	body := management.AuthProviderCreate{
		Slug: slug(), Kind: new(management.AuthProviderKindOauth2), DisplayName: "Code forge", Domains: &[]string{"example.com"},
		AuthorizationUrl: &idp.AuthorizationURL, TokenUrl: &idp.TokenURL, UserinfoUrl: &idp.UserInfoURL,
		ClientId: &idp.ClientID, ClientSecret: &idp.ClientSecret, AutoProvision: new(true),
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

// oauth2SignIn signs the person fields describe in through slug, in a new
// browser.
func (e env) oauth2SignIn(t *testing.T, idp *testkit.FakeOAuth2, slug string, fields map[string]any) (*testkit.Browser, testkit.Visit) {
	t.Helper()
	idp.NextPerson(fields)
	b := testkit.NewBrowser(t, e.srv.URL)
	return b, e.signIn(t, b, slug, "", e.opts())
}

// linkOAuth2 links the person fields describe to the member signed in in b.
func (e env) linkOAuth2(t *testing.T, idp *testkit.FakeOAuth2, b *testkit.Browser, slug string, fields map[string]any) testkit.Visit {
	t.Helper()
	idp.NextPerson(fields)
	res, err := b.LinkMyIdentityWithResponse(t.Context(), slug, management.IdentityLinkStart{})
	if err != nil || res.JSON200 == nil {
		t.Fatalf("starting a link to %s = %d, %v: %s", slug, res.StatusCode(), err, res.Body)
	}
	return b.Visit(t, res.JSON200.StartUrl, e.opts())
}

func wantSignedInAs(t *testing.T, b *testkit.Browser, v testkit.Visit, email string) {
	t.Helper()
	if me := signedIn(t, b); me == nil || me.Member == nil || me.Member.Email != email {
		t.Fatalf("the sign-in ended at %s as %+v, want %s signed in", v.URL, me, email)
	}
}

func TestSigningInThroughAnOAuth2ProviderProvisionsAMemberAndOpensASession(t *testing.T) {
	idp := testkit.StartFakeOAuth2(t)
	e := start(t, testkit.WithProviderFeatures())
	slug := e.createOAuth2(t, idp, func(b *management.AuthProviderCreate) { b.Scopes = &[]string{"read:user", "read:org"} })
	email := uniqueEmail()

	idp.NextPerson(map[string]any{"id": 9007199254740993, "email": email, "name": "Grace Hopper"})
	b := testkit.NewBrowser(t, e.srv.URL)
	v := e.signIn(t, b, slug, "/projects/x/flags?tab=a", e.opts())

	wantSignedInAs(t, b, v, email)
	if v.URL.Path != "/projects/x/flags" || v.URL.RawQuery != "tab=a" {
		t.Errorf("the sign-in ended at %s", v.URL)
	}
	if name := signedIn(t, b).Member.DisplayName; name != "Grace Hopper" {
		t.Errorf("the member is called %q", name)
	}
	if q := idp.Authorized(); q.Get("scope") != "read:user read:org" || q.Get("redirect_uri") != publicURL+"/sso/"+slug+"/callback" || q.Has("prompt") {
		t.Errorf("the provider was asked for %v", q)
	}
	sessions, err := b.ListMySessionsWithResponse(t.Context())
	if err != nil || sessions.JSON200 == nil || len(sessions.JSON200.Items) != 1 {
		t.Fatalf("GET /me/sessions = %v, %v", sessions.StatusCode(), err)
	}
	if s := sessions.JSON200.Items[0]; s.Method != management.SessionMethodOauth2 || s.Provider == nil || *s.Provider != slug {
		t.Errorf("the session = method %s, provider %v; want oauth2 through %s", s.Method, s.Provider, slug)
	}
	if got := e.audited(t, "identity.linked", "member_email", email); len(got) != 1 || got[0]["subject"] != "9007199254740993" {
		t.Errorf("identity.linked = %v, want the whole number as the subject", got)
	}
	if got := e.audited(t, "auth.signed_in", "email", email); len(got) != 1 || got[0]["method"] != "oauth2" || got[0]["provider"] != slug {
		t.Errorf("auth.signed_in = %v", got)
	}
	if testkit.Metric(t, e.srv.Scrape(t), `flagnetic_sso_sign_ins_total{kind="oauth2",result="succeeded"}`) != 1 {
		t.Error("flagnetic_sso_sign_ins_total{kind=oauth2,result=succeeded} is not 1")
	}

	// The neighbour a float could not tell apart is another person.
	other := uniqueEmail()
	b, v = e.oauth2SignIn(t, idp, slug, map[string]any{"id": 9007199254740992, "email": other})
	wantSignedInAs(t, b, v, other)
}

func TestAnOAuth2ProviderIsOfferedOnTheSignInPage(t *testing.T) {
	idp := testkit.StartFakeOAuth2(t)
	e := start(t, testkit.WithProviderFeatures())
	slug := e.createOAuth2(t, idp, nil)
	res, err := e.admin.GetAuthMethodsWithResponse(t.Context(), &management.GetAuthMethodsParams{})
	if err != nil || res.JSON200 == nil {
		t.Fatalf("GET /auth/methods = %v, %v", res.StatusCode(), err)
	}
	for _, p := range res.JSON200.Providers {
		if p.Slug == slug {
			if p.Kind != management.AuthProviderKindOauth2 || p.Icon != management.AuthProviderIconKey {
				t.Errorf("offered as %+v", p)
			}
			return
		}
	}
	t.Errorf("%s is not among %+v", slug, res.JSON200.Providers)
}

// Only the boolean true vouches for an address. Without it nobody is linked to
// a member by it, or becomes one, while a member linked already is known by
// the link.
func TestAnUnverifiedOAuth2EmailLinksAndProvisionsNobody(t *testing.T) {
	idp := testkit.StartFakeOAuth2(t)
	e := start(t, testkit.WithProviderFeatures())
	slug := e.createOAuth2(t, idp, func(b *management.AuthProviderCreate) { b.LinkByEmail = new(true) })
	member := e.passwordMember(t)
	wantSettings(t, e.linkOAuth2(t, idp, member.b, slug, map[string]any{"id": "linked", "email": uniqueEmail(), "email_verified": nil}), "")
	held := testkit.NewMember(t, e.pool, testkit.WithEmail(uniqueEmail()))

	for name, verified := range map[string]any{"absent": nil, "false": false, "a string": "true", "a number": 1} {
		t.Run(name, func(t *testing.T) {
			stranger := uniqueEmail()
			b, v := e.oauth2SignIn(t, idp, slug, map[string]any{"id": "s-" + stranger, "email": stranger, "email_verified": verified})
			wantError(t, v, b, "member_not_found")
			if n := e.memberCount(t, stranger); n != 0 {
				t.Errorf("%d members provisioned", n)
			}
			b, v = e.oauth2SignIn(t, idp, slug, map[string]any{"id": "h-" + stranger, "email": held.Email, "email_verified": verified})
			wantError(t, v, b, "member_not_found")

			b, v = e.oauth2SignIn(t, idp, slug, map[string]any{"id": "linked", "email": stranger, "email_verified": verified})
			wantSignedInAs(t, b, v, member.Email)
		})
	}

	b, v := e.oauth2SignIn(t, idp, slug, map[string]any{"id": "held", "email": held.Email})
	wantSignedInAs(t, b, v, held.Email)
}

func TestAnOAuth2ProviderMayBeTrustedWithUnverifiedEmails(t *testing.T) {
	idp := testkit.StartFakeOAuth2(t)
	e := start(t, testkit.WithProviderFeatures())
	slug := e.createOAuth2(t, idp, func(b *management.AuthProviderCreate) { b.RequireVerifiedEmail = new(false) })
	email := uniqueEmail()
	b, v := e.oauth2SignIn(t, idp, slug, map[string]any{"email": email, "email_verified": nil})
	wantSignedInAs(t, b, v, email)
}

func TestThePersonIsReadFromTheFieldsTheProviderNames(t *testing.T) {
	idp := testkit.StartFakeOAuth2(t)
	e := start(t, testkit.WithProviderFeatures())
	slug := e.createOAuth2(t, idp, func(b *management.AuthProviderCreate) {
		b.Claims = &management.AuthProviderClaimsPatch{
			Subject: ptr("uid"), Email: ptr("mail"), EmailVerified: ptr("mail_confirmed"), Name: ptr("full_name"), Groups: ptr("teams"),
		}
		b.RequiredGroups = &[]string{"eng"}
	})
	email := uniqueEmail()
	person := map[string]any{
		"uid": "u-1", "mail": email, "mail_confirmed": true, "full_name": "Grace Hopper", "teams": []string{"eng"},
		"id": "other", "email": uniqueEmail(), "email_verified": false, "name": "Other", "groups": []string{"ops"},
	}
	b, v := e.oauth2SignIn(t, idp, slug, person)
	wantSignedInAs(t, b, v, email)
	if got := e.audited(t, "identity.linked", "member_email", email); len(got) != 1 || got[0]["subject"] != "u-1" {
		t.Errorf("identity.linked = %v, want the subject u-1", got)
	}

	// The standard field says nothing of an address read from another.
	person["uid"], person["mail"], person["mail_confirmed"], person["email_verified"] = "u-2", uniqueEmail(), nil, true
	b, v = e.oauth2SignIn(t, idp, slug, person)
	wantError(t, v, b, "member_not_found")
}

// The default field speaks of the default email field: a person may be able to
// set another one themselves, and would otherwise sign in under any address.
func TestTheDefaultVerificationDoesNotVouchForARenamedOAuth2EmailField(t *testing.T) {
	idp := testkit.StartFakeOAuth2(t)
	e := start(t, testkit.WithProviderFeatures())
	slug := e.createOAuth2(t, idp, func(b *management.AuthProviderCreate) {
		b.LinkByEmail = ptr(true)
		b.Claims = &management.AuthProviderClaimsPatch{Email: ptr("contact")}
	})
	held := testkit.NewMember(t, e.pool, testkit.WithEmail(uniqueEmail()))
	stranger := uniqueEmail()
	for _, contact := range []string{held.Email, stranger} {
		b, v := e.oauth2SignIn(t, idp, slug, map[string]any{"id": "c-" + contact, "contact": contact, "email_verified": true})
		wantError(t, v, b, "member_not_found")
	}
	if n := e.memberCount(t, stranger); n != 0 {
		t.Errorf("%d members provisioned", n)
	}

	trusting := e.createOAuth2(t, idp, func(b *management.AuthProviderCreate) {
		b.RequireVerifiedEmail = ptr(false)
		b.Claims = &management.AuthProviderClaimsPatch{Email: ptr("contact")}
	})
	b, v := e.oauth2SignIn(t, idp, trusting, map[string]any{"contact": stranger})
	wantSignedInAs(t, b, v, stranger)
}

func TestOAuth2GroupsAdmitAndGrantAsAnyProvidersDo(t *testing.T) {
	idp := testkit.StartFakeOAuth2(t)
	e := start(t, testkit.WithProviderFeatures())
	slug := e.createOAuth2(t, idp, func(b *management.AuthProviderCreate) { b.RequiredGroups = &[]string{"eng"} })
	e.mapGroups(t, slug, management.GroupMapping{Group: "admins", InstanceAdmin: new(true)})
	email := uniqueEmail()

	b, v := e.oauth2SignIn(t, idp, slug, map[string]any{"id": "g-1", "email": email, "groups": []string{"eng", "admins"}})
	wantSignedInAs(t, b, v, email)
	if !signedIn(t, b).Member.InstanceAdmin {
		t.Error("the mapped group did not make the member an instance admin")
	}

	for name, groups := range map[string]any{"none": nil, "a string": "eng", "another": []string{"admins"}} {
		b, v = e.oauth2SignIn(t, idp, slug, map[string]any{"id": "g-1", "email": email, "groups": groups})
		wantError(t, v, b, "group_not_allowed")
		if v.Query("provider") != slug {
			t.Errorf("%s: refused by %q, want %q", name, v.Query("provider"), slug)
		}
	}
}

func TestAMemberReauthenticatesThroughTheirOAuth2Provider(t *testing.T) {
	idp := testkit.StartFakeOAuth2(t)
	c := testkit.Clock()
	e := start(t, testkit.WithProviderFeatures(), testkit.WithClock(c))
	slug := e.createOAuth2(t, idp, nil)
	m := e.passwordMember(t)
	wantSettings(t, e.linkOAuth2(t, idp, m.b, slug, map[string]any{"id": "own"}), "")
	if i := identityAt(t, methodsOf(t, m.b), slug); i.Kind != management.AuthProviderKindOauth2 {
		t.Errorf("linked at a provider of kind %s", i.Kind)
	}
	opened := authenticatedAt(t, m.b)
	c.Advance(20 * time.Minute)

	// Another account of the provider proves nothing about this member.
	idp.NextPerson(map[string]any{"id": "another"})
	wantSettings(t, m.b.Visit(t, e.reauthenticateURL(slug, ""), e.opts()), "attempt_mismatch")
	e.wantUnproved(t, m, opened)

	idp.NextPerson(map[string]any{"id": "own"})
	wantSettings(t, m.b.Visit(t, e.reauthenticateURL(slug, ""), e.opts()), "")
	if got := authenticatedAt(t, m.b); !got.Equal(c.Now()) {
		t.Errorf("authenticated_at = %v, want %v", got, c.Now())
	}
	if q := idp.Authorized(); q.Get("prompt") != "login" {
		t.Errorf("the provider was asked with prompt %q, want login", q.Get("prompt"))
	}
	if got := e.auditedOf(t, "auth.reauthenticated", m.Member); len(got) != 1 || got[0]["method"] != "oauth2" || got[0]["provider"] != slug {
		t.Errorf("auth.reauthenticated = %v, want one by oauth2 through %s", got, slug)
	}
}

func TestAnOAuth2AnswerThatDoesNotSayWhoSignedInFailsTheSignIn(t *testing.T) {
	const jsonType = "application/json"
	idp := testkit.StartFakeOAuth2(t)
	e := start(t, testkit.WithProviderFeatures())
	slug := e.createOAuth2(t, idp, nil)
	elsewhere := httptest.NewServer(testkit.OAuth2Answer(http.StatusOK, jsonType, `{"id":"stolen","email":"ada@example.com","email_verified":true}`))
	t.Cleanup(elsewhere.Close)
	redirect := func(to string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, to, http.StatusTemporaryRedirect) }
	}

	for name, answer := range map[string]http.HandlerFunc{
		"an OAuth2 error":          testkit.OAuth2Answer(http.StatusBadRequest, jsonType, `{"error":"invalid_grant"}`),
		"an error with status 200": testkit.OAuth2Answer(http.StatusOK, jsonType, `{"error":"bad_verification_code"}`),
		"no access token":          testkit.OAuth2Answer(http.StatusOK, jsonType, `{"token_type":"bearer"}`),
		"another host":             redirect(elsewhere.URL),
		"more than a megabyte":     testkit.OAuth2Answer(http.StatusOK, jsonType, `{"access_token":"`+strings.Repeat("a", 2<<20)+`"}`),
	} {
		t.Run("token address: "+name, func(t *testing.T) {
			idp.AnswerNextToken(answer)
			b, v := e.oauth2SignIn(t, idp, slug, nil)
			wantError(t, v, b, "sso_failed")
		})
	}
	for name, answer := range map[string]http.HandlerFunc{
		"an error":             testkit.OAuth2Answer(http.StatusInternalServerError, jsonType, `{"id":"1"}`),
		"no JSON":              testkit.OAuth2Answer(http.StatusOK, "text/html", `<html>sign in</html>`),
		"a list":               testkit.OAuth2Answer(http.StatusOK, jsonType, `[{"id":"1"}]`),
		"two objects":          testkit.OAuth2Answer(http.StatusOK, jsonType, `{"id":"1"}{"id":"2"}`),
		"null":                 testkit.OAuth2Answer(http.StatusOK, jsonType, `null`),
		"no subject":           testkit.OAuth2Answer(http.StatusOK, jsonType, `{"email":"ada@example.com","email_verified":true}`),
		"an empty subject":     testkit.OAuth2Answer(http.StatusOK, jsonType, `{"id":""}`),
		"a fractional subject": testkit.OAuth2Answer(http.StatusOK, jsonType, `{"id":1.0}`),
		"an object as subject": testkit.OAuth2Answer(http.StatusOK, jsonType, `{"id":{"value":"1"}}`),
		"another host":         redirect(elsewhere.URL),
		"more than a megabyte": testkit.OAuth2Answer(http.StatusOK, jsonType, `{"id":"1","bio":"`+strings.Repeat("a", 2<<20)+`"}`),
	} {
		t.Run("user-info address: "+name, func(t *testing.T) {
			idp.AnswerNextUserInfo(answer)
			b, v := e.oauth2SignIn(t, idp, slug, nil)
			wantError(t, v, b, "sso_failed")
		})
	}
}

// What an address that is no token endpoint answers may be anything: the log
// says its status, not what it holds.
func TestARefusedCodeIsLoggedWithoutTheAnswersBody(t *testing.T) {
	idp := testkit.StartFakeOAuth2(t)
	e := start(t, testkit.WithProviderFeatures())
	slug := e.createOAuth2(t, idp, nil)
	idp.AnswerNextToken(testkit.OAuth2Answer(http.StatusForbidden, "text/html", "<html>internal page</html>"))
	b, v := e.oauth2SignIn(t, idp, slug, nil)
	wantError(t, v, b, "sso_failed")
	logged := false
	for _, r := range e.srv.Logs.Find("single sign-on failed") {
		line := strings.ToLower(fmt.Sprint(r.Attrs))
		logged = logged || strings.Contains(line, "403 forbidden")
		if strings.Contains(line, "internal page") {
			t.Errorf("logged the answer: %s", line)
		}
	}
	if !logged {
		t.Error("the log does not say what the token address answered")
	}
}

func TestAnOAuth2ProvidersAnswerIsTakenOnceAndOnlyForItsOwnAttempt(t *testing.T) {
	idp := testkit.StartFakeOAuth2(t)
	e := start(t, testkit.WithProviderFeatures())
	first, second := e.createOAuth2(t, idp, nil), e.createOAuth2(t, idp, nil)

	wrongSecret := e.createOAuth2(t, idp, func(b *management.AuthProviderCreate) { b.ClientSecret = ptr("another-client-secret") })
	b, v := e.oauth2SignIn(t, idp, wrongSecret, nil)
	wantError(t, v, b, "sso_failed")

	idp.DenyNext("access_denied")
	b, v = e.oauth2SignIn(t, idp, first, nil)
	wantError(t, v, b, "idp_error")

	callback := func(slug string) (*testkit.Browser, testkit.Visit) {
		browser := testkit.NewBrowser(t, e.srv.URL)
		o := e.opts()
		o.Stop = func(u *url.URL) bool { return u.Path == "/sso/"+slug+"/callback" }
		return browser, e.signIn(t, browser, slug, "", o)
	}
	b, v = callback(first)
	moved := strings.Replace(v.URL.String(), "/sso/"+first+"/", "/sso/"+second+"/", 1)
	wantError(t, b.Visit(t, moved, e.opts()), b, "sso_failed")

	idp.NextPerson(map[string]any{"email": uniqueEmail()})
	b, v = callback(first)
	if end := b.Visit(t, v.URL.String(), e.opts()); signedIn(t, b) == nil {
		t.Fatalf("the sign-in ended at %s", end.URL)
	}
	again := testkit.NewBrowser(t, e.srv.URL)
	wantError(t, again.Visit(t, v.URL.String(), e.opts()), again, "sso_failed")
}

// A subject of another user-info address, or of another field, equal to a
// linked one would sign in as the member who linked it.
func TestAnOAuth2ProviderWithIdentitiesKeepsWhereItsSubjectsComeFrom(t *testing.T) {
	idp := testkit.StartFakeOAuth2(t)
	e := start(t, testkit.WithProviderFeatures())
	slug := e.createOAuth2(t, idp, nil)
	m := e.passwordMember(t)
	wantSettings(t, e.linkOAuth2(t, idp, m.b, slug, map[string]any{"id": "held"}), "")
	version := e.getProvider(t, slug).Version
	update := func(patch management.AuthProviderPatch) *management.UpdateAuthProviderResponse {
		t.Helper()
		res, err := e.session(t).UpdateAuthProviderWithResponse(t.Context(), slug, &management.UpdateAuthProviderParams{IfMatch: ptr(fmt.Sprintf(`"%d"`, version))}, patch)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	moves := map[string]management.AuthProviderPatch{
		"user-info address": {UserinfoUrl: ptr("https://another.example.com/user")},
		"subject field":     {Claims: &management.AuthProviderClaimsPatch{Subject: ptr("email")}},
	}
	for name, patch := range moves {
		res := update(patch)
		problemOf(t, "another "+name, res.StatusCode(), res.Body, http.StatusConflict)
		if !strings.Contains(string(res.Body), `"provider_identities_linked"`) {
			t.Errorf("another %s = %s, want provider_identities_linked", name, res.Body)
		}
	}
	if res := update(management.AuthProviderPatch{Claims: &management.AuthProviderClaimsPatch{Name: ptr("login")}}); res.JSON200 == nil {
		t.Fatalf("another name field = %d: %s", res.StatusCode(), res.Body)
	}
	version++

	linked := identityAt(t, methodsOf(t, m.b), slug)
	if res, err := m.b.UnlinkMyIdentityWithResponse(t.Context(), linked.Id.String()); err != nil || res.StatusCode() != http.StatusNoContent {
		t.Fatalf("unlinking = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	for name, patch := range moves {
		if res := update(patch); res.JSON200 == nil {
			t.Errorf("another %s without identities = %d: %s", name, res.StatusCode(), res.Body)
		}
		version++
	}
}
