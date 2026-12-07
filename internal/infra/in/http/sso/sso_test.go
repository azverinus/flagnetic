package sso_test

import (
	"cmp"
	"context"
	"crypto/rand"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	pgidentity "github.com/azverinus/flagnetic/internal/infra/out/postgres/identity"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/testkit"
)

func TestMain(m *testing.M) { os.Exit(testkit.Main(m)) }

// publicURL is the address the instance believes it is served at. It is on
// localhost, where a browser accepts cookies without Secure over plain http.
const publicURL = "http://localhost:8080"

type env struct {
	srv   *testkit.Server
	admin *management.ClientWithResponses
	// pool is the database the server runs on.
	pool *pgxpool.Pool
}

func start(t *testing.T, opts ...testkit.ServerOption) env {
	t.Helper()
	return startOn(t, testkit.Pool(t), opts...)
}

// startOn is start for a server running on pool.
func startOn(t *testing.T, pool *pgxpool.Pool, opts ...testkit.ServerOption) env {
	t.Helper()
	srv := testkit.StartServer(t, append([]testkit.ServerOption{testkit.WithBaseURL(publicURL), testkit.WithPool(pool)}, opts...)...)
	t.Cleanup(func() {
		if t.Failed() {
			for _, r := range srv.Logs.Find("single sign-on failed") {
				t.Logf("server: %+v", r)
			}
		}
	})
	return env{srv: srv, pool: pool, admin: testkit.Client(t, srv, testkit.Bootstrap(t, pool))}
}

func ptr[T any](v T) *T { return &v }

func slug() string { return "p" + strings.ToLower(rand.Text()[:12]) }

// provider describes an auth provider to create.
type provider struct {
	slug string
	// displayName is the provider's name; "Corporate SSO" when empty.
	displayName                    string
	issuer, clientID, clientSecret string
	domains                        []string
	linkByEmail, autoProvision     bool
	requireVerifiedEmail           *bool
	// scopes are the scopes asked of the provider; its default when empty.
	scopes []string
	// requiredGroups are the groups of which a person must claim one.
	requiredGroups []string
	// emailClaim is the claim the email is read from; "email" when empty.
	emailClaim string
	// by is the signed-in client creating the provider; the instance admin's
	// fresh session when nil, which cannot sign in once local login is off.
	by *management.ClientWithResponses
}

func (e env) create(t *testing.T, p provider) string {
	t.Helper()
	testkit.RecordSecret(p.clientSecret)
	body := management.AuthProviderCreate{
		Slug: cmp.Or(p.slug, slug()), Kind: new(management.AuthProviderKindOidc), DisplayName: cmp.Or(p.displayName, "Corporate SSO"), Domains: &p.domains,
		Issuer: &p.issuer, ClientId: &p.clientID, ClientSecret: &p.clientSecret,
		LinkByEmail: &p.linkByEmail, AutoProvision: &p.autoProvision,
	}
	if len(p.scopes) > 0 {
		body.Scopes = &p.scopes
	}
	if len(p.requiredGroups) > 0 {
		body.RequiredGroups = &p.requiredGroups
	}
	if p.emailClaim != "" {
		body.Claims = &management.AuthProviderClaimsPatch{Email: &p.emailClaim}
	}
	by := p.by
	if by == nil {
		by = e.session(t)
	}
	res, err := by.CreateAuthProviderWithResponse(t.Context(), body)
	if err != nil || res.JSON201 == nil {
		t.Fatalf("creating the provider: %v, %d: %s", err, res.StatusCode(), res.Body)
	}
	if p.requireVerifiedEmail != nil {
		patch := management.AuthProviderPatch{RequireVerifiedEmail: p.requireVerifiedEmail}
		upd, err := by.UpdateAuthProviderWithResponse(t.Context(), body.Slug,
			&management.UpdateAuthProviderParams{IfMatch: ptr(`"1"`)}, patch)
		if err != nil || upd.JSON200 == nil {
			t.Fatalf("editing the provider: %v, %d: %s", err, upd.StatusCode(), upd.Body)
		}
	}
	return body.Slug
}

func (e env) forged(t *testing.T, idp *testkit.ForgingIDP, change func(*provider)) string {
	t.Helper()
	p := provider{
		issuer: idp.Issuer, clientID: idp.ClientID, clientSecret: idp.ClientSecret, domains: []string{"example.com"},
		autoProvision: true,
	}
	if change != nil {
		change(&p)
	}
	return e.create(t, p)
}

func (e env) opts() testkit.VisitOptions { return testkit.VisitOptions{PublicURL: publicURL} }

// signIn starts a sign-in through slug in b and follows it to its end.
func (e env) signIn(t *testing.T, b *testkit.Browser, slug, returnTo string, o testkit.VisitOptions) testkit.Visit {
	t.Helper()
	u := e.srv.URL + "/sso/" + slug + "/start"
	if returnTo != "" {
		u += "?return_to=" + url.QueryEscape(returnTo)
	}
	return b.Visit(t, u, o)
}

// signedIn reports whether b holds a session, and as whom.
func signedIn(t *testing.T, b *testkit.Browser) *management.Me {
	t.Helper()
	if b.Cookie(management.SessionCookie) == "" {
		return nil
	}
	res, err := b.GetMeWithResponse(t.Context())
	if err != nil || res.JSON200 == nil {
		t.Fatalf("GET /me = %v, %v", res.StatusCode(), err)
	}
	return res.JSON200
}

func (e env) memberCount(t *testing.T, email string) int {
	t.Helper()
	res, err := e.admin.ListMembersWithResponse(t.Context(), &management.ListMembersParams{Q: &email})
	if err != nil || res.JSON200 == nil {
		t.Fatalf("GET /members = %v, %v", res.StatusCode(), err)
	}
	return len(res.JSON200.Items)
}

// audited returns what entries of action hold in after, where the field key
// equals value.
func (e env) audited(t *testing.T, action, key, value string) []map[string]any {
	t.Helper()
	res, err := e.admin.ListAuditEntriesWithResponse(t.Context(), &management.ListAuditEntriesParams{Action: &management.AuditAction{action}})
	if err != nil || res.JSON200 == nil {
		t.Fatalf("GET /audit = %v, %v", res.StatusCode(), err)
	}
	var out []map[string]any
	for _, entry := range res.JSON200.Items {
		if after, _ := entry.After.(map[string]any); after != nil && after[key] == value {
			out = append(out, after)
		}
	}
	return out
}

func uniqueEmail() string { return strings.ToLower(rand.Text()[:10]) + "@example.com" }

func wantError(t *testing.T, v testkit.Visit, b *testkit.Browser, code string) {
	t.Helper()
	if v.URL.Path != "/sign-in" || v.Query("error") != code {
		t.Errorf("the sign-in ended at %s, want /sign-in?error=%s", v.URL, code)
	}
	if b.Cookie(management.SessionCookie) != "" {
		t.Errorf("a session cookie was set by a sign-in that failed with %s", code)
	}
}

func TestSigningInThroughDexProvisionsAMemberAndOpensASessionForTheProvider(t *testing.T) {
	dex := testkit.StartDex(t)
	e := start(t)
	slug := e.create(t, provider{
		slug: testkit.DexSlug(t), issuer: dex.Issuer, clientID: dex.ClientID, clientSecret: dex.ClientSecret, domains: []string{"example.com"},
		autoProvision: true,
	})
	ada := dex.Users[0]
	b := testkit.NewBrowser(t, e.srv.URL)
	o := e.opts()
	o.Login = testkit.DexLogin(ada)

	v := e.signIn(t, b, slug, "/projects/x/flags?tab=a", o)

	if v.URL.Path != "/projects/x/flags" || v.URL.RawQuery != "tab=a" {
		t.Fatalf("the sign-in ended at %s (%d): %s", v.URL, v.Status, v.Body[max(0, len(v.Body)-300):])
	}
	me := signedIn(t, b)
	if me == nil || me.Member == nil || me.Member.Email != ada.Email || me.Credential.Method != management.CredentialMethodSession {
		t.Fatalf("after signing in: %+v", me)
	}
	if b.Cookie("flagnetic_sso") != "" {
		t.Error("the attempt cookie outlived the sign-in")
	}
	sessions, err := b.ListMySessionsWithResponse(t.Context())
	if err != nil || sessions.JSON200 == nil || len(sessions.JSON200.Items) != 1 {
		t.Fatalf("GET /me/sessions = %v, %v", sessions.StatusCode(), err)
	}
	if s := sessions.JSON200.Items[0]; s.Method != management.SessionMethodOidc || s.Provider == nil || *s.Provider != slug {
		t.Errorf("the session = method %s, provider %v; want oidc through %s", s.Method, s.Provider, slug)
	}
	if got := e.audited(t, "member.provisioned", "email", ada.Email); len(got) != 1 || got[0]["provider"] != slug {
		t.Errorf("member.provisioned = %v", got)
	}
	if got := e.audited(t, "identity.linked", "member_email", ada.Email); len(got) != 1 || got[0]["provider"] != slug {
		t.Errorf("identity.linked = %v", got)
	}
	signedInEntries := e.audited(t, "auth.signed_in", "email", ada.Email)
	if len(signedInEntries) != 1 || signedInEntries[0]["method"] != "oidc" || signedInEntries[0]["provider"] != slug {
		t.Errorf("auth.signed_in = %v", signedInEntries)
	}
	scrape := e.srv.Scrape(t)
	if testkit.Metric(t, scrape, `flagnetic_sso_sign_ins_total{kind="oidc",result="succeeded"}`) < 1 {
		t.Errorf("flagnetic_sso_sign_ins_total{result=succeeded} not counted:\n%s", scrape)
	}

	// The next sign-in, in a browser that holds nothing, finds the member
	// through the identity it linked and provisions nobody.
	again := testkit.NewBrowser(t, e.srv.URL)
	if v = e.signIn(t, again, slug, "", o); v.URL.Path != "/" {
		t.Errorf("the second sign-in ended at %s", v.URL)
	}
	if other := signedIn(t, again); other == nil || other.Member == nil || other.Member.Id != me.Member.Id {
		t.Errorf("the second sign-in = %+v, want the same member", other)
	}
	if n := len(e.audited(t, "member.provisioned", "email", ada.Email)); n != 1 {
		t.Errorf("%d members provisioned for one person", n)
	}
}

func TestAPersonOutsideTheProvidersDomainsIsNotProvisioned(t *testing.T) {
	dex := testkit.StartDex(t)
	e := start(t)
	slug := e.create(t, provider{
		slug: testkit.DexSlug(t), issuer: dex.Issuer, clientID: dex.ClientID, clientSecret: dex.ClientSecret, domains: []string{"example.com"}, autoProvision: true, linkByEmail: true,
	})
	alan := dex.Users[2] // alan@example.org
	b := testkit.NewBrowser(t, e.srv.URL)
	o := e.opts()
	o.Login = testkit.DexLogin(alan)

	v := e.signIn(t, b, slug, "", o)

	wantEmailRefused(t, v, b, alan.Email)
	if n := e.memberCount(t, alan.Email); n != 0 {
		t.Errorf("%d members named after a person the provider does not vouch for", n)
	}
}

func TestATokenTheProviderForgedOpensNoSessionAndCreatesNoMember(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	for _, tc := range []struct {
		name  string
		fault testkit.Fault
	}{
		{"signed by another key", testkit.SignedByOtherKey},
		{"for another audience", testkit.WrongAudience},
		{"by another issuer", testkit.WrongIssuer},
		{"expired", testkit.Expired},
		{"answering another nonce", testkit.WrongNonce},
	} {
		t.Run(tc.name, func(t *testing.T) {
			slug := e.forged(t, idp, nil)
			email := uniqueEmail()
			idp.NextClaims(map[string]any{"email": email})
			idp.FailNext(tc.fault)
			b := testkit.NewBrowser(t, e.srv.URL)

			wantError(t, e.signIn(t, b, slug, "", e.opts()), b, "sso_failed")
			if n := e.memberCount(t, email); n != 0 {
				t.Errorf("%d members created by a forged token", n)
			}
		})
	}
}

func TestAClientSecretTheProviderDoesNotKnowFailsTheSignIn(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, func(p *provider) { p.clientSecret = "not-the-secret" })
	b := testkit.NewBrowser(t, e.srv.URL)

	wantError(t, e.signIn(t, b, slug, "", e.opts()), b, "sso_failed")
}

func TestAnAnswerOfTheProviderIsTakenOnce(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	idp.NextClaims(map[string]any{"email": uniqueEmail()})
	b := testkit.NewBrowser(t, e.srv.URL)
	o := e.opts()
	o.Stop = func(u *url.URL) bool { return strings.HasPrefix(u.Path, "/sso/complete/") }
	held := e.signIn(t, b, slug, "", o)
	if !strings.HasPrefix(held.URL.Path, "/sso/complete/") {
		t.Fatalf("the sign-in reached %s before completing", held.URL)
	}
	callback := callbackOf(t, e, slug, b)

	// The provider's answer, delivered again, is a state already used.
	replay := b.Visit(t, callback, testkit.VisitOptions{Stop: func(*url.URL) bool { return false }})

	if replay.URL.Path != "/sign-in" || replay.Query("error") != "sso_failed" {
		t.Errorf("the replayed answer ended at %s, want /sign-in?error=sso_failed", replay.URL)
	}
}

// callbackOf starts a second sign-in in b and returns the address the
// provider sends the browser back to, not yet fetched.
func callbackOf(t *testing.T, e env, slug string, b *testkit.Browser) string {
	t.Helper()
	o := e.opts()
	var callback string
	o.Stop = func(u *url.URL) bool {
		if strings.HasSuffix(u.Path, "/callback") {
			callback = u.String()
			return true
		}
		return false
	}
	e.signIn(t, b, slug, "", o)
	// Take the answer once, as the browser should.
	first := b.Visit(t, callback, testkit.VisitOptions{Stop: func(u *url.URL) bool { return strings.HasPrefix(u.Path, "/sso/complete/") }})
	if !strings.HasPrefix(first.URL.Path, "/sso/complete/") {
		t.Fatalf("the first answer reached %s", first.URL)
	}
	return callback
}

func TestACompletionFromAnotherBrowserChangesNothing(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, func(p *provider) { p.linkByEmail = true })
	email := uniqueEmail()
	idp.NextClaims(map[string]any{"email": email})
	victim := testkit.NewBrowser(t, e.srv.URL)
	o := e.opts()
	o.Stop = func(u *url.URL) bool { return strings.HasPrefix(u.Path, "/sso/complete/") }
	held := e.signIn(t, victim, slug, "", o)
	if !strings.HasPrefix(held.URL.Path, "/sso/complete/") {
		t.Fatalf("the sign-in reached %s before completing", held.URL)
	}

	// Another browser, which holds no attempt cookie, completes it.
	attacker := testkit.NewBrowser(t, e.srv.URL)
	got := attacker.Visit(t, held.URL.String(), testkit.VisitOptions{})

	wantError(t, got, attacker, "attempt_mismatch")
	if n := e.memberCount(t, email); n != 0 {
		t.Errorf("%d members provisioned by a completion from another browser", n)
	}
	if n := len(e.audited(t, "identity.linked", "member_email", email)); n != 0 {
		t.Errorf("%d identities linked by a completion from another browser", n)
	}
	// The attempt is gone: the browser that started it cannot complete it.
	wantError(t, victim.Visit(t, held.URL.String(), testkit.VisitOptions{}), victim, "sso_failed")
	if n := e.memberCount(t, email); n != 0 {
		t.Errorf("%d members provisioned after the attempt was spent", n)
	}
}

func TestACompletionPresentingAnotherAttemptsCookieChangesNothing(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	email := uniqueEmail()
	idp.NextClaims(map[string]any{"email": email})
	victim := testkit.NewBrowser(t, e.srv.URL)
	o := e.opts()
	o.Stop = func(u *url.URL) bool { return strings.HasPrefix(u.Path, "/sso/complete/") }
	held := e.signIn(t, victim, slug, "", o)

	// The other browser has started an attempt of its own, so it holds a
	// cookie, but not the victim's.
	attacker := testkit.NewBrowser(t, e.srv.URL)
	attacker.Visit(t, e.srv.URL+"/sso/"+slug+"/start", testkit.VisitOptions{Stop: func(u *url.URL) bool { return u.Host != strings.TrimPrefix(e.srv.URL, "http://") }})
	got := attacker.Visit(t, held.URL.String(), testkit.VisitOptions{})

	wantError(t, got, attacker, "attempt_mismatch")
	if n := e.memberCount(t, email); n != 0 {
		t.Errorf("%d members provisioned", n)
	}
}

func TestACompletionFromAnotherBrowserLinksNoExistingMember(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, func(p *provider) { p.linkByEmail, p.autoProvision = true, false })
	m := testkit.NewMember(t, testkit.Pool(t))
	idp.NextClaims(map[string]any{"email": m.Email, "sub": "subject-" + m.Email})
	victim := testkit.NewBrowser(t, e.srv.URL)
	o := e.opts()
	o.Stop = func(u *url.URL) bool { return strings.HasPrefix(u.Path, "/sso/complete/") }
	held := e.signIn(t, victim, slug, "", o)
	if !strings.HasPrefix(held.URL.Path, "/sso/complete/") {
		t.Fatalf("the sign-in reached %s before completing", held.URL)
	}

	attacker := testkit.NewBrowser(t, e.srv.URL)
	wantError(t, attacker.Visit(t, held.URL.String(), testkit.VisitOptions{}), attacker, "attempt_mismatch")

	if n := len(e.audited(t, "identity.linked", "member_email", m.Email)); n != 0 {
		t.Errorf("%d identities linked to an existing member by a completion from another browser", n)
	}
	// Every session a sign-in opens records auth.signed_in with it.
	if n := len(e.audited(t, "auth.signed_in", "email", m.Email)); n != 0 {
		t.Errorf("%d sessions opened by a completion from another browser", n)
	}
}

func TestAnAnswerOfTheProviderOpenedInAnotherBrowserSignsNobodyIn(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	email := uniqueEmail()
	idp.NextClaims(map[string]any{"email": email})
	victim := testkit.NewBrowser(t, e.srv.URL)
	o := e.opts()
	var callback string
	o.Stop = func(u *url.URL) bool {
		if strings.HasSuffix(u.Path, "/callback") {
			callback = u.String()
			return true
		}
		return false
	}
	e.signIn(t, victim, slug, "", o)
	if callback == "" {
		t.Fatal("the provider never answered")
	}

	// Another browser opens the provider's answer before the victim does.
	attacker := testkit.NewBrowser(t, e.srv.URL)
	wantError(t, attacker.Visit(t, callback, testkit.VisitOptions{}), attacker, "attempt_mismatch")

	if n := e.memberCount(t, email); n != 0 {
		t.Errorf("%d members provisioned by an answer opened in another browser", n)
	}
	// The answer is spent, and with it the attempt.
	wantError(t, victim.Visit(t, callback, testkit.VisitOptions{}), victim, "sso_failed")
	if n := e.memberCount(t, email); n != 0 {
		t.Errorf("%d members provisioned after the answer was spent", n)
	}
}

func TestAnAttemptExpiresAfterTenMinutes(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	c := testkit.Clock()
	e := start(t, testkit.WithClock(c))
	slug := e.forged(t, idp, nil)
	idp.NextClaims(map[string]any{"email": uniqueEmail()})
	b := testkit.NewBrowser(t, e.srv.URL)
	o := e.opts()
	o.Stop = func(u *url.URL) bool { return strings.HasSuffix(u.Path, "/callback") }
	held := e.signIn(t, b, slug, "", o)

	c.Advance(11 * time.Minute)

	wantError(t, b.Visit(t, held.URL.String(), testkit.VisitOptions{}), b, "sso_failed")
}

func TestTheProvidersRefusalSurfacesAsAnIDPError(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	idp.DenyNext("access_denied")
	b := testkit.NewBrowser(t, e.srv.URL)

	wantError(t, e.signIn(t, b, slug, "", e.opts()), b, "idp_error")
}

func TestOnlyAPathOnTheInstanceIsReturnedTo(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	for _, tc := range []struct{ returnTo, want string }{
		{"/projects/x/flags?tab=a", "/projects/x/flags"},
		{"https://evil.com", "/"},
		{"//evil.com", "/"},
		{`/\evil.com`, "/"},
		{"/%5Cevil.com", "/"},
		{"/a\r\nSet-Cookie: x=1", "/"},
	} {
		t.Run(tc.returnTo, func(t *testing.T) {
			idp.NextClaims(map[string]any{"email": uniqueEmail()})
			b := testkit.NewBrowser(t, e.srv.URL)

			v := e.signIn(t, b, slug, tc.returnTo, e.opts())

			if v.URL.Host != strings.TrimPrefix(e.srv.URL, "http://") || v.URL.Path != tc.want {
				t.Errorf("returning to %q ended at %s, want %s on the instance", tc.returnTo, v.URL, tc.want)
			}
			if signedIn(t, b) == nil {
				t.Error("no session")
			}
		})
	}
}

func TestAnEmailIsLinkedToAnExistingMemberOnlyWhenTheProviderVouchesForIt(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	pool := testkit.Pool(t)
	for _, tc := range []struct {
		name     string
		change   func(*provider)
		claims   map[string]any
		userInfo map[string]any
		want     string // "" for a sign-in
		// failed is the reason auth.sign_in_failed records for the member, ""
		// when a refusal records none: the provider does not vouch for the
		// email, so the person is not known as the member.
		failed string
	}{
		{"a verified email in the domains", func(p *provider) { p.linkByEmail = true }, nil, nil, "", ""},
		{"linking by email off", func(*provider) {}, nil, nil, "member_not_found", "not_linked"},
		{"an unverified email", func(p *provider) { p.linkByEmail = true }, map[string]any{"email_verified": false}, nil, "member_not_found", ""},
		{"a verification the token does not state", func(p *provider) { p.linkByEmail = true }, map[string]any{"email_verified": nil}, nil, "member_not_found", ""},
		{"a verification stated as a string", func(p *provider) { p.linkByEmail = true }, map[string]any{"email_verified": "true"}, nil, "member_not_found", ""},
		{"an unverified email where verification is not required", func(p *provider) { p.linkByEmail, p.requireVerifiedEmail = true, ptr(false) },
			map[string]any{"email_verified": false}, nil, "", ""},
		// email_verified speaks of the standard email claim alone: with another
		// claim as the email it would vouch for an address the person may have
		// set themselves.
		{"an email read from another claim than the verified one", func(p *provider) { p.linkByEmail, p.emailClaim = true, "upn" },
			map[string]any{"email": nil, "upn": "{email}", "email_verified": true}, nil, "member_not_found", ""},
		{"an email read from another claim where verification is not required",
			func(p *provider) { p.linkByEmail, p.emailClaim, p.requireVerifiedEmail = true, "upn", ptr(false) },
			map[string]any{"email": nil, "upn": "{email}"}, nil, "", ""},
		{"an email outside the domains", func(p *provider) { p.linkByEmail, p.domains = true, []string{"corp.example.net"} }, nil, nil, "email_not_allowed", ""},
		{"an email only UserInfo holds", func(p *provider) { p.linkByEmail = true }, map[string]any{"email": nil},
			map[string]any{"sub": "subject-1", "email": "{email}", "email_verified": true}, "", ""},
		{"a UserInfo email the token's verification does not vouch for", func(p *provider) { p.linkByEmail = true },
			map[string]any{"email": nil, "email_verified": true}, map[string]any{"sub": "subject-1", "email": "{email}"}, "member_not_found", ""},
		{"a UserInfo answer for another subject", func(p *provider) { p.linkByEmail = true }, map[string]any{"email": nil},
			map[string]any{"sub": "someone-else", "email": "{email}", "email_verified": true}, "member_not_found", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			slug := e.forged(t, idp, func(p *provider) { p.autoProvision = false; tc.change(p) })
			m := testkit.NewMember(t, pool)
			claims := map[string]any{"email": m.Email, "sub": "subject-" + m.Email}
			for k, v := range tc.claims {
				if v == "{email}" {
					v = m.Email
				}
				claims[k] = v
			}
			if tc.userInfo != nil {
				info := map[string]any{}
				for k, v := range tc.userInfo {
					if v == "{email}" {
						v = m.Email
					}
					info[k] = v
				}
				if info["sub"] == "subject-1" {
					info["sub"] = claims["sub"]
				}
				idp.NextUserInfo(info)
			}
			idp.NextClaims(claims)
			b := testkit.NewBrowser(t, e.srv.URL)

			v := e.signIn(t, b, slug, "", e.opts())

			if tc.want != "" {
				wantError(t, v, b, tc.want)
				failed := e.audited(t, "auth.sign_in_failed", "email", m.Email)
				switch {
				case tc.failed == "" && len(failed) != 0:
					t.Errorf("auth.sign_in_failed recorded for a member the provider does not vouch for: %v", failed)
				case tc.failed != "" && (len(failed) != 1 || failed[0]["provider"] != slug || failed[0]["reason"] != tc.failed):
					t.Errorf("auth.sign_in_failed = %v, want one with reason %s", failed, tc.failed)
				}
				return
			}
			me := signedIn(t, b)
			if me == nil || me.Member == nil || me.Member.Email != m.Email {
				t.Fatalf("signed in as %+v, want the existing member %s", me, m.Email)
			}
			if n := e.memberCount(t, m.Email); n != 1 {
				t.Errorf("%d members hold %s", n, m.Email)
			}
		})
	}
}

func TestAnInvitedMemberIsNotActivatedByAnEmailTheProviderDoesNotVouchFor(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, func(p *provider) { p.linkByEmail = true })
	invited := testkit.NewMember(t, testkit.Pool(t), testkit.WithStatus(access.MemberInvited))
	idp.NextClaims(map[string]any{"email": invited.Email, "email_verified": false})
	b := testkit.NewBrowser(t, e.srv.URL)

	wantError(t, e.signIn(t, b, slug, "", e.opts()), b, "member_not_found")
	// Anyone can claim an address the provider does not verify, so the
	// refusal fills no member's audit trail.
	if failed := e.audited(t, "auth.sign_in_failed", "email", invited.Email); len(failed) != 0 {
		t.Errorf("auth.sign_in_failed = %v, want none", failed)
	}
	if got := e.statusOf(t, invited.ID); got != management.MemberStatusInvited {
		t.Errorf("the invited member is %s, want invited still", got)
	}
}

func TestADeactivatedMemberCannotSignInAndTheFailureIsAudited(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	email := uniqueEmail()
	idp.NextClaims(map[string]any{"email": email})
	first := testkit.NewBrowser(t, e.srv.URL)
	e.signIn(t, first, slug, "", e.opts())
	me := signedIn(t, first)
	if me == nil || me.Member == nil {
		t.Fatal("the first sign-in failed")
	}
	if res, err := e.admin.DeactivateMemberWithResponse(t.Context(), me.Member.Id.String()); err != nil || res.StatusCode() != http.StatusOK {
		t.Fatalf("deactivating = %v, %v", res.StatusCode(), err)
	}
	idp.NextClaims(map[string]any{"email": email})
	b := testkit.NewBrowser(t, e.srv.URL)

	wantError(t, e.signIn(t, b, slug, "", e.opts()), b, "member_deactivated")
	failed := e.audited(t, "auth.sign_in_failed", "email", email)
	if len(failed) != 1 || failed[0]["method"] != "oidc" || failed[0]["provider"] != slug || failed[0]["reason"] != "deactivated" {
		t.Errorf("auth.sign_in_failed = %v", failed)
	}
}

func TestADisabledOrUnknownProviderAnswers404(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	if res, err := e.admin.DisableAuthProviderWithResponse(t.Context(), slug); err != nil || res.StatusCode() != http.StatusOK {
		t.Fatalf("disabling = %v, %v", res.StatusCode(), err)
	}
	b := testkit.NewBrowser(t, e.srv.URL)

	for _, path := range []string{
		"/sso/" + slug + "/start", "/sso/" + slug + "/callback?state=x&code=y",
		"/sso/nobody-" + slug + "/start", "/sso/nobody-" + slug + "/callback?state=x&code=y",
	} {
		if v := b.Visit(t, e.srv.URL+path, testkit.VisitOptions{}); v.Status != http.StatusNotFound {
			t.Errorf("GET %s = %d, want 404", path, v.Status)
		}
	}
}

func TestACompletionNamingNoAttemptRedirectsToTheSignInPage(t *testing.T) {
	e := start(t)
	b := testkit.NewBrowser(t, e.srv.URL)

	v := b.Visit(t, e.srv.URL+"/sso/complete/"+rand.Text(), testkit.VisitOptions{})

	wantError(t, v, b, "sso_failed")
}

func TestAProviderWithIdentitiesCannotBeDeleted(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	idp.NextClaims(map[string]any{"email": uniqueEmail()})
	b := testkit.NewBrowser(t, e.srv.URL)
	e.signIn(t, b, slug, "", e.opts())

	res, err := e.admin.DeleteAuthProviderWithResponse(t.Context(), slug)

	if err != nil || res.StatusCode() != http.StatusConflict || !strings.Contains(string(res.Body), `"provider_in_use"`) ||
		!strings.Contains(string(res.Body), "identities") {
		t.Errorf("DELETE = %d: %s", res.StatusCode(), res.Body)
	}
}

func TestTheAttemptCookieIsHostBoundWhereCookiesAreSecure(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	for _, tc := range []struct {
		name, baseURL string
		options       []testkit.ServerOption
		wantName      string
		wantSecure    bool
	}{
		{"https", "https://flags.example.com", nil, "__Host-flagnetic_sso", true},
		{"localhost over http", "http://localhost:8080", nil, "flagnetic_sso", false},
		{"insecure cookies allowed", "http://flags.example.com", []testkit.ServerOption{testkit.WithInsecureCookies()}, "flagnetic_sso", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := testkit.StartServer(t, append([]testkit.ServerOption{testkit.WithBaseURL(tc.baseURL)}, tc.options...)...)
			e := env{srv: srv, pool: testkit.Pool(t), admin: testkit.Client(t, srv, testkit.InstanceAdminToken(t))}
			slug := e.forged(t, idp, nil)
			client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
			req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, srv.URL+"/sso/"+slug+"/start", nil)
			if err != nil {
				t.Fatal(err)
			}

			res, err := client.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			_ = res.Body.Close()

			var found *http.Cookie
			for _, c := range res.Cookies() {
				if strings.HasSuffix(c.Name, "flagnetic_sso") {
					found = c
				}
			}
			if found == nil || found.Name != tc.wantName || found.Secure != tc.wantSecure || !found.HttpOnly || found.Path != "/" ||
				found.Domain != "" || found.SameSite != http.SameSiteLaxMode || found.MaxAge != 600 {
				t.Errorf("the attempt cookie = %+v, want %s (secure %v), HttpOnly, Lax, path /, no domain, 10 minutes", found, tc.wantName, tc.wantSecure)
			}
			if res.StatusCode != http.StatusFound || !strings.HasPrefix(res.Header.Get("Location"), idp.Issuer+"/authorize?") {
				t.Errorf("start = %d to %s", res.StatusCode, res.Header.Get("Location"))
			}
			loc, _ := url.Parse(res.Header.Get("Location"))
			q := loc.Query()
			if q.Get("code_challenge_method") != "S256" || q.Get("code_challenge") == "" || q.Get("state") == "" || q.Get("nonce") == "" ||
				q.Get("response_type") != "code" || q.Get("redirect_uri") != tc.baseURL+"/sso/"+slug+"/callback" {
				t.Errorf("authorization request = %v", q)
			}
		})
	}
}

// startOnly asks to start a sign-in at slug without following where it leads.
func (e env) startOnly(t *testing.T, slug string) *http.Response {
	t.Helper()
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Get(e.srv.URL + "/sso/" + slug + "/start")
	if err != nil {
		t.Fatalf("GET /sso/%s/start: %v", slug, err)
	}
	_ = res.Body.Close()
	return res
}

func TestStartingSignInsIsLimitedPerClientAddress(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	c := testkit.Clock()
	e := start(t, testkit.WithClock(c))
	slug := e.forged(t, idp, nil)

	for i := range 60 {
		if res := e.startOnly(t, slug); res.StatusCode != http.StatusFound {
			t.Fatalf("start %d = %d, want the redirect to the provider", i+1, res.StatusCode)
		}
	}
	res := e.startOnly(t, slug)
	if res.StatusCode != http.StatusTooManyRequests || res.Header.Get("Retry-After") == "" {
		t.Errorf("the 61st start in a minute = %d with Retry-After %q, want 429 with one", res.StatusCode, res.Header.Get("Retry-After"))
	}

	c.Advance(61 * time.Second)
	if res := e.startOnly(t, slug); res.StatusCode != http.StatusFound {
		t.Errorf("a start in the next window = %d, want the redirect to the provider", res.StatusCode)
	}
}

func TestAProviderWhoseDiscoveryFailsIsAskedOnceWhileItKeepsFailing(t *testing.T) {
	var asked atomic.Int32
	down := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked.Add(1)
		http.Error(w, "down", http.StatusInternalServerError)
	}))
	t.Cleanup(down.Close)
	e := start(t)
	slug := e.create(t, provider{issuer: down.URL, clientID: "c", clientSecret: "s", domains: []string{"example.com"}})

	for range 5 {
		res := e.startOnly(t, slug)
		if loc := res.Header.Get("Location"); res.StatusCode != http.StatusSeeOther || !strings.Contains(loc, "error=sso_failed") {
			t.Fatalf("a start at a provider that is down = %d to %q, want the sign-in page with sso_failed", res.StatusCode, loc)
		}
	}
	if n := asked.Load(); n != 1 {
		t.Errorf("the provider's discovery was fetched %d times for five starts, want one", n)
	}
}

func TestSimultaneousStartsAtOneProviderShareOneDiscoveryFetch(t *testing.T) {
	var asked atomic.Int32
	// The answer is slow, so every start arrives while the first fetch is
	// still out: without sharing it each would fetch on its own.
	slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked.Add(1)
		time.Sleep(300 * time.Millisecond)
		http.Error(w, "down", http.StatusInternalServerError)
	}))
	t.Cleanup(slow.Close)
	e := start(t)
	slug := e.create(t, provider{issuer: slow.URL, clientID: "c", clientSecret: "s", domains: []string{"example.com"}})

	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	var wg sync.WaitGroup
	statuses := make([]int, 5)
	for i := range statuses {
		wg.Go(func() {
			res, err := client.Get(e.srv.URL + "/sso/" + slug + "/start")
			if err != nil {
				t.Errorf("GET /sso/%s/start: %v", slug, err)
				return
			}
			_ = res.Body.Close()
			statuses[i] = res.StatusCode
		})
	}
	wg.Wait()
	for i, s := range statuses {
		if s != http.StatusSeeOther {
			t.Errorf("start %d = %d, want the sign-in page with the failure", i+1, s)
		}
	}
	if n := asked.Load(); n != 1 {
		t.Errorf("the provider's discovery was fetched %d times for five simultaneous starts, want one", n)
	}
}

// session returns the instance admin signed in afresh, for the operations
// that create access (inviting, granting, reactivating, promoting and issuing
// a password reset, and replacing group mappings, editing auth providers and
// auth settings) and refuse every API token. It is signed in at each call,
// since a session ends with the idle timeout a test's clock may outrun.
func (e env) session(t *testing.T) *management.ClientWithResponses {
	t.Helper()
	return testkit.InstanceAdminSessionOn(t, e.srv, e.pool)
}

func TestSigningOutOfASingleSignOnSessionIsAuditedWithItsMethodAndProvider(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	email := uniqueEmail()
	idp.NextClaims(map[string]any{"email": email})
	b := testkit.NewBrowser(t, e.srv.URL)
	if me := signedIn(t, e.signInAs(t, b, slug)); me == nil {
		t.Fatal("the sign-in opened no session")
	}

	out, err := b.SignOutWithResponse(t.Context())
	if err != nil || out.StatusCode() != http.StatusNoContent {
		t.Fatalf("signing out = %v, %v", out.StatusCode(), err)
	}
	got := e.audited(t, "auth.signed_out", "email", email)
	if len(got) != 1 || got[0]["method"] != "oidc" || got[0]["provider"] != slug {
		t.Errorf("auth.signed_out = %v, want method oidc through %s", got, slug)
	}
}

// signInAs signs b in through slug and returns it.
func (e env) signInAs(t *testing.T, b *testkit.Browser, slug string) *testkit.Browser {
	t.Helper()
	if v := e.signIn(t, b, slug, "", e.opts()); v.URL.Path != "/" {
		t.Fatalf("the sign-in ended at %s", v.URL)
	}
	return b
}

// TestASignInCompletedWhileAProviderIsChangedWaitsForTheChange holds the auth
// settings and then the provider, the order a change of a provider takes,
// while a first sign-in through it completes: the sign-in waits for the
// change, and neither is ended as a deadlock.
func TestASignInCompletedWhileAProviderIsChangedWaitsForTheChange(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	email := uniqueEmail()
	idp.NextClaims(map[string]any{"email": email, "groups": []string{"engineering"}})
	b := testkit.NewBrowser(t, e.srv.URL)
	o := e.opts()
	o.Stop = func(u *url.URL) bool { return strings.HasPrefix(u.Path, "/sso/complete/") }
	held := e.signIn(t, b, slug, "", o)
	if !strings.HasPrefix(held.URL.Path, "/sso/complete/") {
		t.Fatalf("the sign-in reached %s before completing", held.URL)
	}

	var (
		wg   sync.WaitGroup
		done testkit.Visit
	)
	err := postgres.NewTransactor(e.pool).Within(t.Context(), func(ctx context.Context) error {
		if _, err := pgaccess.NewStore(e.pool).LockAuthSettings(ctx); err != nil {
			return err
		}
		wg.Go(func() { done = b.Visit(t, held.URL.String(), e.opts()) })
		// The sign-in runs as far as it can before the provider is locked.
		time.Sleep(300 * time.Millisecond)
		_, err := pgidentity.NewStore(e.pool).LockProvider(ctx, slug)
		return err
	})
	wg.Wait()
	if err != nil {
		t.Fatalf("the change of the provider: %v", err)
	}
	if done.URL.Path != "/" {
		t.Fatalf("the sign-in ended at %s", done.URL)
	}
	if me := signedIn(t, b); me == nil || me.Member == nil || me.Member.Email != email {
		t.Errorf("signed in as %v, want %s", me, email)
	}
}

// A completion that read its provider enabled, then waited for the change that
// disables it, opens no session: disabling ended those the provider had opened.
func TestASignInCompletedWhileItsProviderIsDisabledOpensNoSession(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	email, _ := e.provisionedMember(t, idp, slug, "sub-known")
	idp.NextClaims(map[string]any{"email": email, "sub": "sub-known"})
	b := testkit.NewBrowser(t, e.srv.URL)
	o := e.opts()
	o.Stop = func(u *url.URL) bool { return strings.HasPrefix(u.Path, "/sso/complete/") }
	held := e.signIn(t, b, slug, "", o)
	if !strings.HasPrefix(held.URL.Path, "/sso/complete/") {
		t.Fatalf("the sign-in reached %s before completing", held.URL)
	}

	var (
		wg   sync.WaitGroup
		done testkit.Visit
	)
	store := pgidentity.NewStore(e.pool)
	err := postgres.NewTransactor(e.pool).Within(t.Context(), func(ctx context.Context) error {
		if _, err := pgaccess.NewStore(e.pool).LockAuthSettings(ctx); err != nil {
			return err
		}
		wg.Go(func() { done = b.Visit(t, held.URL.String(), e.opts()) })
		// The sign-in runs as far as the lock.
		time.Sleep(300 * time.Millisecond)
		p, err := store.LockProvider(ctx, slug)
		if err != nil {
			return err
		}
		p, _ = p.Disable(time.Now())
		return store.SetProviderEnabled(ctx, p)
	})
	wg.Wait()
	if err != nil {
		t.Fatalf("disabling the provider: %v", err)
	}
	wantError(t, done, b, "sso_failed")
}

// An address that differs from a member's only by a letter Unicode folds into
// an ASCII one (U+212A KELVIN SIGN is k) is another address: whoever claims it
// is not the member, however the database's collation folds.
func TestAnEmailThatOnlyUnicodeFoldingEquatesLinksNoMember(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, func(p *provider) { p.autoProvision, p.linkByEmail = false, true })
	kate := testkit.NewMember(t, testkit.Pool(t), testkit.WithEmail("kate"+strings.ToLower(rand.Text()[:6])+"@example.com"))
	forged := "\u212A" + kate.Email[1:]

	idp.NextClaims(map[string]any{"sub": "sub-forged", "email": forged, "email_verified": true})
	b := testkit.NewBrowser(t, e.srv.URL)
	wantError(t, e.signIn(t, b, slug, "", e.opts()), b, "member_not_found")
	if n := len(e.audited(t, "identity.linked", "member_email", kate.Email)); n != 0 {
		t.Errorf("%d identities linked to %s, want none", n, kate.Email)
	}

	// The same address in ASCII, in another case, still is the member.
	idp.NextClaims(map[string]any{"sub": "sub-real", "email": strings.ToUpper(kate.Email[:1]) + kate.Email[1:], "email_verified": true})
	b = testkit.NewBrowser(t, e.srv.URL)
	if v := e.signIn(t, b, slug, "", e.opts()); v.URL.Path != "/" {
		t.Errorf("the sign-in with the address in another case ended at %s", v.URL)
	}
}

// Every instant the server reasons about is the application clock's. A token
// the wall clock still holds valid is expired when the application clock
// reads two hours later, as SAML assertions already are.
func TestAnIDTokenExpiredByTheApplicationClockIsRefused(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	// The identity provider signs tokens valid for an hour from the wall clock.
	c := clock.NewFake(time.Now().Add(2 * time.Hour))
	e := start(t, testkit.WithClock(c))
	slug := e.forged(t, idp, nil)

	idp.NextClaims(map[string]any{"email": uniqueEmail()})
	b := testkit.NewBrowser(t, e.srv.URL)
	wantError(t, e.signIn(t, b, slug, "", e.opts()), b, "sso_failed")

	// A token valid at the application clock's time signs in.
	address := uniqueEmail()
	idp.NextClaims(map[string]any{"email": address, "iat": c.Now().Unix(), "exp": c.Now().Add(time.Hour).Unix()})
	b = testkit.NewBrowser(t, e.srv.URL)
	if v := e.signIn(t, b, slug, "", e.opts()); v.URL.Path != "/" {
		t.Errorf("a token valid by the application clock ended at %s", v.URL)
	}
}
