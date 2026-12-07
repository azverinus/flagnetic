package sso_test

import (
	"context"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	pgidentity "github.com/azverinus/flagnetic/internal/infra/out/postgres/identity"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// reauthenticate has the member signed in in b prove who they are through
// slug, whose person is subject, and follows it to its end.
func (e env) reauthenticate(t *testing.T, idp *testkit.ForgingIDP, b *testkit.Browser, slug, subject string, claims map[string]any) testkit.Visit {
	t.Helper()
	all := map[string]any{"email": uniqueEmail(), "sub": subject}
	for k, v := range claims {
		all[k] = v
	}
	idp.NextClaims(all)
	return b.Visit(t, e.reauthenticateURL(slug, ""), e.opts())
}

func (e env) reauthenticateURL(slug, returnTo string) string {
	q := url.Values{"intent": {"reauthenticate"}}
	if returnTo != "" {
		q.Set("return_to", returnTo)
	}
	return e.srv.URL + "/sso/" + slug + "/start?" + q.Encode()
}

// authenticatedAt is when the member signed in in b last proved, in that
// session, who they are.
func authenticatedAt(t *testing.T, b *testkit.Browser) time.Time {
	t.Helper()
	res, err := b.ListMySessionsWithResponse(t.Context())
	if err != nil || res.JSON200 == nil {
		t.Fatalf("listing the sessions = %v, %v", res, err)
	}
	for _, s := range res.JSON200.Items {
		if s.Current {
			return s.AuthenticatedAt
		}
	}
	t.Fatal("no session is the current one")
	return time.Time{}
}

// auditedOf returns what the entries of action about m hold in after. It asks
// for m's alone: the tests share a database, and an entry made on a test clock
// is older than those of the tests on the real one, which would push it off
// the first page.
func (e env) auditedOf(t *testing.T, action string, m testkit.Member) []map[string]any {
	t.Helper()
	res, err := e.admin.ListAuditEntriesWithResponse(t.Context(),
		&management.ListAuditEntriesParams{Action: &management.AuditAction{action}, EntityId: ptr(m.ID.String())})
	if err != nil || res.JSON200 == nil {
		t.Fatalf("GET /audit = %v, %v", res.StatusCode(), err)
	}
	var out []map[string]any
	for _, entry := range res.JSON200.Items {
		after, _ := entry.After.(map[string]any)
		out = append(out, after)
	}
	return out
}

// wantUnproved fails unless the session in b last proved who its member is at
// want, and no re-authentication of email was recorded.
func (e env) wantUnproved(t *testing.T, m memberAt, want time.Time) {
	t.Helper()
	if got := authenticatedAt(t, m.b); !got.Equal(want) {
		t.Errorf("authenticated_at = %v, want it left at %v", got, want)
	}
	if n := len(e.auditedOf(t, "auth.reauthenticated", m.Member)); n != 0 {
		t.Errorf("%d auth.reauthenticated entries, want none", n)
	}
}

func TestAMemberReauthenticatesThroughTheirProvider(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	c := testkit.Clock()
	e := start(t, testkit.WithClock(c))
	slug := e.forged(t, idp, nil)
	m := e.passwordMember(t)
	e.link(t, idp, m.b, slug, "own-subject", nil)
	if q := idp.Authorized(); q.Has("prompt") || q.Has("max_age") {
		t.Errorf("a link asked for prompt %q and max_age %q, want neither", q.Get("prompt"), q.Get("max_age"))
	}
	session := m.b.Cookie(management.SessionCookie)
	c.Advance(20 * time.Minute)

	idp.NextClaims(map[string]any{"email": uniqueEmail(), "sub": "own-subject"})
	v := m.b.Visit(t, e.reauthenticateURL(slug, "/settings/profile"), e.opts())
	if v.URL.Path != "/settings/profile" || v.Query("error") != "" {
		t.Fatalf("the re-authentication ended at %s", v.URL)
	}
	if q := idp.Authorized(); q.Get("prompt") != "login" || q.Get("max_age") != "0" {
		t.Errorf("the provider was asked for prompt %q and max_age %q, want login and 0", q.Get("prompt"), q.Get("max_age"))
	}
	if got := authenticatedAt(t, m.b); !got.Equal(c.Now()) {
		t.Errorf("authenticated_at = %v, want %v", got, c.Now())
	}
	if m.b.Cookie(management.SessionCookie) != session {
		t.Error("re-authenticating replaced the session")
	}
	if m.b.Cookie("flagnetic_sso") != "" {
		t.Error("the attempt cookie outlived the re-authentication")
	}
	if i := identityAt(t, methodsOf(t, m.b), slug); i.LastSignInAt != nil {
		t.Errorf("the identity records a sign-in at %v: nobody signed in through it", i.LastSignInAt)
	}
	got := e.auditedOf(t, "auth.reauthenticated", m.Member)
	if len(got) != 1 || got[0]["method"] != "oidc" || got[0]["provider"] != slug {
		t.Errorf("auth.reauthenticated = %v, want one by oidc through %s", got, slug)
	}
	if n := len(e.auditedOf(t, "auth.signed_in", m.Member)); n != 1 {
		t.Errorf("%d auth.signed_in entries, want only the password's", n)
	}
	if testkit.Metric(t, e.srv.Scrape(t), `flagnetic_sso_sign_ins_total{kind="oidc",result="reauthenticated"}`) != 1 {
		t.Error("flagnetic_sso_sign_ins_total{result=reauthenticated} is not 1")
	}
}

func TestAnotherPersonAtTheProviderReauthenticatesNobody(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	c := testkit.Clock()
	e := start(t, testkit.WithClock(c))
	slug := e.forged(t, idp, func(p *provider) { p.linkByEmail = true })
	m, other := e.passwordMember(t), e.passwordMember(t)
	e.link(t, idp, m.b, slug, "subject-of-m", nil)
	e.link(t, idp, other.b, slug, "subject-of-other", nil)
	proved, otherProved := authenticatedAt(t, m.b), authenticatedAt(t, other.b)
	c.Advance(20 * time.Minute)

	t.Run("another member", func(t *testing.T) {
		wantSettings(t, e.reauthenticate(t, idp, m.b, slug, "subject-of-other", nil), "attempt_mismatch")
	})
	// A sign-in would link or provision either of these; a re-authentication
	// takes only an identity the member holds already.
	t.Run("a subject nobody is linked to, with the member's own email", func(t *testing.T) {
		wantSettings(t, e.reauthenticate(t, idp, m.b, slug, "stranger", map[string]any{"email": m.Email}), "attempt_mismatch")
	})
	t.Run("a person unknown to the instance", func(t *testing.T) {
		email := uniqueEmail()
		wantSettings(t, e.reauthenticate(t, idp, m.b, slug, "newcomer", map[string]any{"email": email}), "attempt_mismatch")
		if n := e.memberCount(t, email); n != 0 {
			t.Errorf("%d members provisioned", n)
		}
	})
	e.wantUnproved(t, m, proved)
	e.wantUnproved(t, other, otherProved)
	if n := len(methodsOf(t, m.b).Identities); n != 1 {
		t.Errorf("the member holds %d identities, want the one they linked", n)
	}
}

func TestAReauthenticationCompletesOnlyInTheSessionThatStartedIt(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	c := testkit.Clock()
	e := start(t, testkit.WithClock(c))
	slug := e.forged(t, idp, nil)
	// hold starts a re-authentication of a member long signed in and stops it
	// where their browser would complete it.
	hold := func(t *testing.T, subject string) (memberAt, time.Time, string) {
		t.Helper()
		m := e.passwordMember(t)
		e.link(t, idp, m.b, slug, subject, nil)
		proved := authenticatedAt(t, m.b)
		c.Advance(time.Minute)
		idp.NextClaims(map[string]any{"email": uniqueEmail(), "sub": subject})
		o := e.opts()
		o.Stop = func(u *url.URL) bool { return strings.HasPrefix(u.Path, "/sso/complete/") }
		return m, proved, m.b.Visit(t, e.reauthenticateURL(slug, ""), o).URL.String()
	}

	t.Run("another browser of the same member", func(t *testing.T) {
		m, proved, completion := hold(t, "held-1")
		other := testkit.NewBrowser(t, e.srv.URL)
		other.SignIn(t, m.Email, m.Password)
		wantSettings(t, other.Visit(t, completion, testkit.VisitOptions{}), "attempt_mismatch")
		e.wantUnproved(t, m, proved)
	})
	t.Run("the same browser signed in as another member", func(t *testing.T) {
		m, _, completion := hold(t, "held-2")
		other := testkit.NewMember(t, testkit.Pool(t))
		m.b.SignIn(t, other.Email, other.Password)
		proved := authenticatedAt(t, m.b)
		c.Advance(time.Minute)
		wantSettings(t, m.b.Visit(t, completion, testkit.VisitOptions{}), "attempt_mismatch")
		e.wantUnproved(t, memberAt{Member: other, b: m.b}, proved)
	})
	t.Run("a browser signed out", func(t *testing.T) {
		m, _, completion := hold(t, "held-3")
		if res, err := m.b.SignOutWithResponse(t.Context()); err != nil || res.StatusCode() != http.StatusNoContent {
			t.Fatalf("signing out = %v, %v", res.StatusCode(), err)
		}
		if v := m.b.Visit(t, completion, testkit.VisitOptions{}); v.Query("error") != "attempt_mismatch" {
			t.Errorf("the re-authentication ended at %s", v.URL)
		}
		if m.b.Cookie(management.SessionCookie) != "" {
			t.Error("completing a re-authentication opened a session")
		}
	})
}

func TestAReauthenticationStartsOnlyInALiveSession(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	b := testkit.NewBrowser(t, e.srv.URL)
	wantError(t, b.Visit(t, e.reauthenticateURL(slug, ""), e.opts()), b, "attempt_mismatch")
	if idp.Authorized() != nil {
		t.Error("a browser nobody is signed in in was sent to the provider")
	}
	m := e.passwordMember(t)
	if v := m.b.Visit(t, e.reauthenticateURL("no-such-provider", ""), e.opts()); v.Status != http.StatusNotFound {
		t.Errorf("an unknown provider = %d at %s, want 404", v.Status, v.URL)
	}
}

func TestASignInTheProviderRemembersDoesNotReauthenticate(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	c := testkit.Clock()
	e := start(t, testkit.WithClock(c))
	slug := e.forged(t, idp, nil)
	m := e.passwordMember(t)
	e.link(t, idp, m.b, slug, "own-subject", nil)
	proved := authenticatedAt(t, m.b)
	c.Advance(20 * time.Minute)

	remembered := map[string]any{"auth_time": c.Now().Add(-3 * time.Minute).Unix()}
	wantSettings(t, e.reauthenticate(t, idp, m.b, slug, "own-subject", remembered), "sso_failed")
	e.wantUnproved(t, m, proved)

	if v := e.reauthenticate(t, idp, m.b, slug, "own-subject", map[string]any{"auth_time": c.Now().Unix()}); v.Query("error") != "" {
		t.Fatalf("a sign-in made for the re-authentication ended at %s", v.URL)
	}
	if got := authenticatedAt(t, m.b); !got.Equal(c.Now()) {
		t.Errorf("authenticated_at = %v, want %v", got, c.Now())
	}
}

func TestAReauthenticationTheProviderRefusesReturnsToTheSettings(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	m := e.passwordMember(t)
	e.link(t, idp, m.b, slug, "own-subject", nil)
	proved := authenticatedAt(t, m.b)
	idp.DenyNext("login_required")
	wantSettings(t, m.b.Visit(t, e.reauthenticateURL(slug, ""), e.opts()), "idp_error")
	e.wantUnproved(t, m, proved)
}

func TestAMemberReauthenticatesThroughASAMLProvider(t *testing.T) {
	idp := testkit.StartForgingSAMLIDP(t)
	c := testkit.Clock()
	idp.Now = c.Now
	e := start(t, testkit.WithClock(c))
	slug := e.createSAML(t, idp, nil).Slug
	person := samlPerson(uniqueEmail())
	b, v := e.samlSignIn(t, idp, slug, "", person)
	if signedIn(t, b) == nil {
		t.Fatalf("signing in ended at %s", v.URL)
	}
	signedInAt := c.Now()
	c.Advance(20 * time.Minute)

	// The provider created this member, who never set a password.
	res, err := b.ReauthenticateWithResponse(t.Context(), management.Reauthentication{Password: new("no-password-was-ever-set")})
	if err != nil {
		t.Fatal(err)
	}
	if p := res.ApplicationproblemJSON422; p == nil || p.Code != "invalid_credentials" {
		t.Errorf("a password from a member who holds none = %d %s, want 422 invalid_credentials", res.StatusCode(), res.Body)
	}

	// begin starts a re-authentication and holds it at the identity provider.
	begin := func(t *testing.T) samlTrip {
		t.Helper()
		o := e.opts()
		o.Stop = func(u *url.URL) bool { return strings.HasPrefix(u.String(), idp.SSOURL) }
		sp := e.spMetadata(t, slug)
		trip := samlTrip{b: b, slug: slug, req: idp.ParseRequest(t, b.Visit(t, e.reauthenticateURL(slug, ""), o).URL, sp), sp: sp}
		if !trip.req.ForceAuthn {
			t.Error("the AuthnRequest does not ask to authenticate the person anew")
		}
		return trip
	}
	remembered := person
	remembered.AuthenticatedAgo = 3 * time.Minute
	wantSettings(t, e.answer(t, idp, begin(t), remembered), "sso_failed")
	if got := authenticatedAt(t, b); !got.Equal(signedInAt) {
		t.Errorf("authenticated_at = %v after a remembered sign-in, want it left at %v", got, signedInAt)
	}
	if v := e.answer(t, idp, begin(t), person); v.URL.Path != "/settings" || v.Query("error") != "" {
		t.Fatalf("the re-authentication ended at %s", v.URL)
	}
	if got := authenticatedAt(t, b); !got.Equal(c.Now()) {
		t.Errorf("authenticated_at = %v, want %v", got, c.Now())
	}
	if trip := e.samlStart(t, testkit.NewBrowser(t, e.srv.URL), idp, slug, ""); trip.req.ForceAuthn {
		t.Error("a sign-in asks to authenticate the person anew")
	}
}

func TestAnEnforcedMemberReauthenticatesThroughTheirProviderOnly(t *testing.T) {
	idp, otherIDP := testkit.StartForgingIDP(t), testkit.StartForgingIDP(t)
	e := startIsolated(t)
	corp := e.forged(t, idp, noFallback("example.com"))
	other := e.forged(t, otherIDP, func(p *provider) {
		noFallback("elsewhere.example")(p)
		p.requiredGroups = []string{"eng"}
	})
	m := testkit.NewMember(t, e.pool, testkit.WithEmail("ann@example.com"))
	at := memberAt{Member: m, b: testkit.NewBrowser(t, e.srv.URL)}
	at.b.SignIn(t, m.Email, m.Password)
	e.link(t, idp, at.b, corp, "ann-at-corp", nil)
	inGroup := map[string]any{"groups": []string{"eng"}}
	wantSettings(t, e.linkClaiming(t, otherIDP, at.b, other, map[string]any{"sub": "ann-elsewhere", "groups": inGroup["groups"]}, nil), "")
	enforce(t, e.session(t), "example.com", corp)
	idp.NextClaims(map[string]any{"email": m.Email, "sub": "ann-at-corp"})
	if v := e.signIn(t, at.b, corp, "", e.opts()); signedIn(t, at.b) == nil {
		t.Fatalf("signing in through the enforced provider ended at %s", v.URL)
	}
	proved := authenticatedAt(t, at.b)

	// Refused before the password is looked at, so a wrong one is told, and
	// counted, no differently.
	for what, password := range map[string]string{"the right password": m.Password, "a wrong password": "not-" + m.Password} {
		res, err := at.b.ReauthenticateWithResponse(t.Context(), management.Reauthentication{Password: &password})
		if err != nil {
			t.Fatal(err)
		}
		wantRefused(t, "re-authenticating with "+what, res.StatusCode(), res.Body, res.ApplicationproblemJSON403, http.StatusForbidden, "sso_required", corp)
	}
	// Outside the groups the other provider requires, they are told the same:
	// joining one would not let them in there.
	for what, claims := range map[string]map[string]any{"in a required group": inGroup, "outside the required groups": nil} {
		v := e.reauthenticate(t, otherIDP, at.b, other, "ann-elsewhere", claims)
		wantSettings(t, v, "sso_required")
		if v.Query("provider") != corp {
			t.Errorf("%s, the refusal names the provider %q, want %q", what, v.Query("provider"), corp)
		}
	}
	e.wantUnproved(t, at, proved)
	if v := e.reauthenticate(t, idp, at.b, corp, "ann-at-corp", nil); v.Query("error") != "" {
		t.Errorf("re-authenticating through the enforced provider ended at %s", v.URL)
	}
}

// A re-authentication judges the provider and the session where it records
// the proof, so one held up by a change made meanwhile proves nothing after
// it.
func TestAReauthenticationHeldWhileWhatItRestsOnEndsProvesNothing(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	for name, end := range map[string]func(ctx context.Context, e env, m testkit.Member, slug string) error{
		"its provider is disabled": func(ctx context.Context, e env, _ testkit.Member, slug string) error {
			store := pgidentity.NewStore(e.pool)
			p, err := store.LockProvider(ctx, slug)
			if err != nil {
				return err
			}
			disabled, _ := p.Disable(time.Now())
			return store.SetProviderEnabled(ctx, disabled)
		},
		"its session is revoked": func(ctx context.Context, e env, m testkit.Member, _ string) error {
			store := pgaccess.NewStore(e.pool)
			sessions, err := store.MemberSessions(ctx, m.ID)
			if err != nil {
				return err
			}
			return store.RevokeSession(ctx, sessions[0].ID, time.Now())
		},
	} {
		t.Run(name, func(t *testing.T) {
			e := start(t)
			slug := e.forged(t, idp, nil)
			m := e.passwordMember(t)
			subject := "held-while-" + slug
			e.link(t, idp, m.b, slug, subject, nil)
			idp.NextClaims(map[string]any{"email": uniqueEmail(), "sub": subject})
			o := e.opts()
			o.Stop = func(u *url.URL) bool { return strings.HasPrefix(u.Path, "/sso/complete/") }
			completion := m.b.Visit(t, e.reauthenticateURL(slug, ""), o).URL.String()

			var (
				wg   sync.WaitGroup
				done testkit.Visit
			)
			err := postgres.NewTransactor(e.pool).Within(t.Context(), func(ctx context.Context) error {
				if _, err := pgaccess.NewStore(e.pool).LockAuthSettings(ctx); err != nil {
					return err
				}
				wg.Go(func() { done = m.b.Visit(t, completion, e.opts()) })
				testkit.WaitForLockWaits(t, e.pool, 1)
				return end(ctx, e, m.Member, slug)
			})
			wg.Wait()
			if err != nil {
				t.Fatal(err)
			}
			wantSettings(t, done, "sso_failed")
			if n := len(e.auditedOf(t, "auth.reauthenticated", m.Member)); n != 0 {
				t.Errorf("%d auth.reauthenticated entries, want none", n)
			}
		})
	}
}
