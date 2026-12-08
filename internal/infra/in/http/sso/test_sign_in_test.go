package sso_test

import (
	"context"
	"net/http"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/infra/in/http/scim"
	"github.com/azverinus/flagnetic/internal/infra/in/worker"
	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// instanceAdmin returns an instance admin signed in with their password.
func (e env) instanceAdmin(t *testing.T) memberAt {
	t.Helper()
	m := testkit.NewMember(t, e.pool, testkit.AsInstanceAdmin())
	b := testkit.NewBrowser(t, e.srv.URL)
	b.SignIn(t, m.Email, m.Password)
	return memberAt{Member: m, b: b}
}

// startTest starts a test of slug in b and returns where the browser is sent.
func startTest(t *testing.T, b *testkit.Browser, slug string) string {
	t.Helper()
	res, err := b.StartTestSignInWithResponse(t.Context(), slug)
	if err != nil || res.JSON200 == nil {
		t.Fatalf("starting a test of %s = %v, %d: %s", slug, err, res.StatusCode(), res.Body)
	}
	return res.JSON200.StartUrl
}

// testOf returns the identifier of the result v returned to the page of slug
// with.
func testOf(t *testing.T, v testkit.Visit, slug string) string {
	t.Helper()
	if v.URL.Path != "/admin/auth-providers/"+slug || v.Query("test") == "" {
		t.Fatalf("the test ended at %s, want the page of %s with its result", v.URL, slug)
	}
	return v.Query("test")
}

// result reads, in b, the result v returned to the page of slug with.
func result(t *testing.T, b *testkit.Browser, v testkit.Visit, slug string) management.TestSignIn {
	t.Helper()
	res, err := b.GetTestSignInWithResponse(t.Context(), slug, testOf(t, v, slug))
	if err != nil || res.JSON200 == nil {
		t.Fatalf("reading the result = %v, %d: %s", err, res.StatusCode(), res.Body)
	}
	return *res.JSON200
}

// test tests slug in b with the person claims describe, and returns the result.
func (e env) test(t *testing.T, idp *testkit.ForgingIDP, b *testkit.Browser, slug string, claims map[string]any) management.TestSignIn {
	t.Helper()
	idp.NextClaims(claims)
	return result(t, b, b.Visit(t, startTest(t, b, slug), e.opts()), slug)
}

func (e env) setEnabled(t *testing.T, slug string, enabled bool) {
	t.Helper()
	var (
		status int
		err    error
	)
	if enabled {
		var res *management.EnableAuthProviderResponse
		res, err = e.session(t).EnableAuthProviderWithResponse(t.Context(), slug)
		status = res.StatusCode()
	} else {
		var res *management.DisableAuthProviderResponse
		res, err = e.session(t).DisableAuthProviderWithResponse(t.Context(), slug)
		status = res.StatusCode()
	}
	if err != nil || status != http.StatusOK {
		t.Fatalf("switching %s to %t = %v, %d", slug, enabled, err, status)
	}
}

// wantVerdict fails unless r would do outcome with the member holding email, ""
// for none, or refuse them with code.
func wantVerdict(t *testing.T, r management.TestSignIn, outcome management.TestSignInOutcome, email, code string) {
	t.Helper()
	v := r.Verdict
	if v.Outcome != outcome || (v.Code == nil) != (code == "") || (v.Code != nil && *v.Code != code) {
		t.Errorf("the verdict is %s with the code %v, want %s %q", v.Outcome, v.Code, outcome, code)
	}
	if (v.Member == nil) != (email == "") || (v.Member != nil && v.Member.Email != email) {
		t.Errorf("the verdict concerns %+v, want %q", v.Member, email)
	}
}

// state is what a test sign-in must leave as it was: the members, the ways in
// and sessions of one of them, the invitation, the grants in a project, the
// provider with the members it counts, and the whole audit log.
type state struct{ Members, Methods, Sessions, Invitation, Grants, Provider, Audit string }

func (e env) state(t *testing.T, slug, project, invitation string, m memberAt) state {
	t.Helper()
	var s state
	read := func(to *string) func(status int, body []byte, err error) {
		return func(status int, body []byte, err error) {
			t.Helper()
			if err != nil || status != http.StatusOK {
				t.Fatalf("reading the state: %v, %d: %s", err, status, body)
			}
			*to = string(body)
		}
	}
	members, err := e.admin.ListMembersWithResponse(t.Context(), &management.ListMembersParams{})
	read(&s.Members)(members.StatusCode(), members.Body, err)
	methods, err := m.b.ListMyIdentitiesWithResponse(t.Context())
	read(&s.Methods)(methods.StatusCode(), methods.Body, err)
	sessions, err := m.b.ListMySessionsWithResponse(t.Context())
	read(&s.Sessions)(sessions.StatusCode(), sessions.Body, err)
	open, err := testkit.NewBrowser(t, e.srv.URL).GetInvitationWithResponse(t.Context(), invitation)
	read(&s.Invitation)(open.StatusCode(), open.Body, err)
	grants, err := e.admin.ListGrantsWithResponse(t.Context(), project)
	read(&s.Grants)(grants.StatusCode(), grants.Body, err)
	p, err := e.admin.GetAuthProviderWithResponse(t.Context(), slug)
	read(&s.Provider)(p.StatusCode(), p.Body, err)
	audit, err := e.admin.ListAuditEntriesWithResponse(t.Context(), &management.ListAuditEntriesParams{})
	read(&s.Audit)(audit.StatusCode(), audit.Body, err)
	return s
}

func TestATestSignInSaysWhatASignInWouldDoAndChangesNothing(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := startOn(t, testkit.FreshPool(t), testkit.WithClock(testkit.Clock()))
	slug := e.forged(t, idp, func(p *provider) { p.linkByEmail, p.requiredGroups = true, []string{"eng", "ops"} })
	project := e.project(t)
	e.mapGroups(t, slug, projectMapping("eng", project, "developer"), allMembersMapping(project, "viewer"), projectMapping("all", project, "viewer"),
		projectMapping("sales", project, "owner"), adminMapping("it"))
	linkedEmail := uniqueEmail()
	e.forgedPerson(t, idp, slug, linkedEmail, map[string]any{"groups": []string{"ops"}})
	active, invitedEmail, deactivated := e.passwordMember(t), uniqueEmail(), uniqueEmail()
	invitation, _ := e.inviteTo(t, invitedEmail, project, "maintainer")
	testkit.NewMember(t, e.pool, testkit.WithEmail(deactivated), testkit.WithStatus(access.MemberDeactivated))
	admin := e.instanceAdmin(t)
	person := func(email string, groups ...string) map[string]any {
		return map[string]any{"sub": "sub-" + email, "email": email, "name": "Ada Lovelace", "groups": groups}
	}
	e.setEnabled(t, slug, false)
	before := e.state(t, slug, project, invitation, active)
	viewer := management.TestSignInGrant{Project: project, Role: "viewer", Groups: []string{}, AllMembers: true}
	newcomer, outsider := uniqueEmail(), "ada@elsewhere.example"

	for _, tc := range []struct {
		name    string
		claims  map[string]any
		outcome management.TestSignInOutcome
		member  string
		code    string
		matched []string
		grants  []management.TestSignInGrant
		admin   bool
	}{
		{name: "a newcomer", claims: person(newcomer, "eng", "all"), outcome: "provision", member: newcomer, matched: []string{"eng"}, grants: []management.TestSignInGrant{
			{Project: project, Role: "developer", Groups: []string{"eng"}}, {Project: project, Role: "viewer", Groups: []string{"all"}, AllMembers: true},
		}},
		{name: "a member linked already", claims: person(linkedEmail, "ops", "it"), outcome: "sign_in", member: linkedEmail, matched: []string{"ops"},
			grants: []management.TestSignInGrant{viewer}, admin: true},
		{name: "a member holding the address", claims: person(active.Email, "ops"), outcome: "link", member: active.Email, matched: []string{"ops"},
			grants: []management.TestSignInGrant{viewer}},
		{name: "an invited member", claims: person(invitedEmail, "ops"), outcome: "activate_invitation", member: invitedEmail, matched: []string{"ops"},
			grants: []management.TestSignInGrant{viewer}},
		{name: "a deactivated member", claims: person(deactivated, "ops"), outcome: "refuse", member: deactivated, code: "member_deactivated", matched: []string{"ops"}},
		{name: "an address outside the domains", claims: person(outsider, "ops"), outcome: "refuse", code: "email_not_allowed", matched: []string{"ops"}},
		{name: "a linked member outside the required groups", claims: person(linkedEmail, "sales"), outcome: "refuse", member: linkedEmail, code: "group_not_allowed", matched: []string{}},
		{name: "a newcomer without groups", claims: map[string]any{"sub": "s", "email": newcomer}, outcome: "refuse", code: "group_not_allowed", matched: []string{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := e.test(t, idp, admin.b, slug, tc.claims)
			wantVerdict(t, r, tc.outcome, tc.member, tc.code)
			if r.Verdict.Member != nil && (r.Verdict.Member.Id == nil) != (tc.outcome == "provision") {
				t.Errorf("the member's identifier is %v", r.Verdict.Member.Id)
			}
			if r.RequiredGroups == nil || !slices.Equal(r.RequiredGroups.Required, []string{"eng", "ops"}) || !slices.Equal(r.RequiredGroups.Matched, tc.matched) {
				t.Errorf("required groups = %+v, want %v matched", r.RequiredGroups, tc.matched)
			}
			if len(r.Grants) != len(tc.grants) || (len(tc.grants) > 0 && !reflect.DeepEqual(r.Grants, tc.grants)) || r.InstanceAdmin != tc.admin {
				t.Errorf("grants = %+v, instance admin %t; want %+v, %t", r.Grants, r.InstanceAdmin, tc.grants, tc.admin)
			}
			c := r.Claims
			if c == nil || c.Subject != tc.claims["sub"] || c.Email != tc.claims["email"] || !c.EmailVerified || c.Hd != nil {
				t.Fatalf("claims = %+v, want those sent: %v", c, tc.claims)
			}
			if sent, ok := tc.claims["groups"].([]string); ok != (c.Groups != nil) || (ok && !slices.Equal(*c.Groups, sent)) {
				t.Errorf("groups = %v, want %v", c.Groups, sent)
			}
			if got := e.state(t, slug, project, invitation, active); got != before {
				t.Errorf("the test changed something:\n%+v\nwas\n%+v", got, before)
			}
			if me := signedIn(t, admin.b); me == nil || me.Member == nil || me.Member.Email != admin.Email {
				t.Errorf("the admin is signed in as %+v after the test", me)
			}
		})
	}
	if strings.Contains(e.srv.Scrape(t), `flagnetic_sso_sign_ins_total{kind="oidc",result="group_not_allowed"}`) {
		t.Error("a test was counted as a sign-in")
	}
	if got := e.startOnly(t, slug).StatusCode; got != http.StatusNotFound {
		t.Errorf("a sign-in through the disabled provider starts with %d", got)
	}
}

func TestATestSignInCountsTheMembersSCIMGroupsAmongTheirGroups(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	project := e.project(t)
	e.mapGroups(t, slug, projectMapping("pushed", project, "developer"), projectMapping("claimed before", project, "owner"))
	email := uniqueEmail()
	directory := e.scimClient(t, slug)
	user, err := directory.CreateUserWithApplicationScimPlusJSONBodyWithResponse(t.Context(), scim.User{UserName: &email, ExternalId: ptr("sub-" + email)})
	if err != nil || user.ApplicationscimJSON201 == nil {
		t.Fatalf("provisioning: %v, %d: %s", err, user.StatusCode(), user.Body)
	}
	admin := e.instanceAdmin(t)
	// Before they ever sign in, the directory's external ID says who they are.
	wantVerdict(t, e.test(t, idp, admin.b, slug, map[string]any{"sub": "sub-" + email, "email": "x@elsewhere.example"}), "link", email, "")

	e.forgedPerson(t, idp, slug, email, map[string]any{"groups": []string{"claimed before"}})
	group, err := directory.CreateGroupWithApplicationScimPlusJSONBodyWithResponse(t.Context(), scim.Group{
		DisplayName: ptr("pushed"), Members: &[]scim.ResourceRef{{Value: memberID(t, e, email)}},
	})
	if err != nil || group.ApplicationscimJSON201 == nil {
		t.Fatalf("pushing the group: %v, %d: %s", err, group.StatusCode(), group.Body)
	}

	// The groups claimed now replace those claimed before; the pushed one stays.
	r := e.test(t, idp, admin.b, slug, map[string]any{"sub": "sub-" + email, "email": email, "groups": []string{}})
	want := []management.TestSignInGrant{{Project: project, Role: "developer", Groups: []string{"pushed"}}}
	if !reflect.DeepEqual(r.Grants, want) {
		t.Errorf("grants = %+v, want %+v", r.Grants, want)
	}
}

func TestADraftIsTestedOnceItsConnectionIsComplete(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	testkit.RecordSecret(idp.ClientSecret)
	admin := e.instanceAdmin(t)
	s := slug()
	created, err := admin.b.CreateAuthProviderWithResponse(t.Context(), management.AuthProviderCreate{
		Slug: s, Kind: new(management.AuthProviderKindOidc), DisplayName: "Draft", Issuer: &idp.Issuer,
	})
	if err != nil || created.JSON201 == nil {
		t.Fatalf("creating the draft: %v, %d: %s", err, created.StatusCode(), created.Body)
	}
	res, err := admin.b.StartTestSignInWithResponse(t.Context(), s)
	if err != nil {
		t.Fatal(err)
	}
	wantProblem(t, "testing without a client", res.StatusCode(), res.Body, http.StatusConflict, "provider_incomplete")
	if !strings.Contains(string(res.Body), `"client_id"`) || !strings.Contains(string(res.Body), `"client_secret"`) {
		t.Errorf("the refusal does not name what is missing: %s", res.Body)
	}

	upd, err := admin.b.UpdateAuthProviderWithResponse(t.Context(), s, &management.UpdateAuthProviderParams{IfMatch: ptr(`"1"`)},
		management.AuthProviderPatch{ClientId: &idp.ClientID, ClientSecret: &idp.ClientSecret})
	if err != nil || upd.JSON200 == nil {
		t.Fatalf("connecting the draft: %v, %d: %s", err, upd.StatusCode(), upd.Body)
	}
	email := uniqueEmail()
	r := e.test(t, idp, admin.b, s, map[string]any{"sub": "sub-" + email, "email": email})
	wantVerdict(t, r, "refuse", "", "email_not_allowed")
	if r.RequiredGroups == nil || len(r.RequiredGroups.Required) != 0 {
		t.Errorf("required groups = %+v, want none required", r.RequiredGroups)
	}

	missing, err := admin.b.StartTestSignInWithResponse(t.Context(), slug())
	if err != nil || missing.StatusCode() != http.StatusNotFound {
		t.Errorf("testing an unknown provider = %v, %d", err, missing.StatusCode())
	}
}

func TestATestSignInThroughASAMLProvider(t *testing.T) {
	idp := testkit.StartForgingSAMLIDP(t)
	e := start(t)
	p := e.createSAML(t, idp, nil)
	sp := e.spMetadata(t, p.Slug)
	e.setEnabled(t, p.Slug, false)
	admin := e.instanceAdmin(t)
	begin := func() samlTrip {
		u, err := url.Parse(startTest(t, admin.b, p.Slug))
		if err != nil {
			t.Fatal(err)
		}
		return samlTrip{b: admin.b, slug: p.Slug, req: idp.ParseRequest(t, u, sp), sp: sp}
	}
	email := uniqueEmail()
	person := samlPerson(email)
	person.Attributes["groups"] = []string{"eng"}

	r := result(t, admin.b, e.answer(t, idp, begin(), person), p.Slug)
	wantVerdict(t, r, "provision", email, "")
	if r.Verdict.Member.DisplayName != "Ada Lovelace" || r.Claims == nil || r.Claims.Groups == nil || !slices.Equal(*r.Claims.Groups, []string{"eng"}) {
		t.Errorf("the result is %+v", r)
	}
	if n := e.memberCount(t, email); n != 0 {
		t.Errorf("%d members created by a test", n)
	}

	// A response that is no answer to the request fails as a sign-in would.
	trip := begin()
	trip.req.ID = "_another"
	failed := result(t, admin.b, e.answer(t, idp, trip, samlPerson(email)), p.Slug)
	wantVerdict(t, failed, "refuse", "", "sso_failed")
}

func TestATestSignInThroughAnOAuth2ProviderAndAGoogleAccount(t *testing.T) {
	oauth2, google := testkit.StartFakeOAuth2(t), testkit.StartForgingGoogle(t)
	e := start(t, testkit.WithProviderFeatures(), testkit.WithForgedGoogle(google))
	admin := e.instanceAdmin(t)

	forge := e.createOAuth2(t, oauth2, nil)
	e.setEnabled(t, forge, false)
	email := uniqueEmail()
	oauth2.NextPerson(map[string]any{"id": 4711, "email": email, "email_verified": true, "name": "Ada"})
	r := result(t, admin.b, admin.b.Visit(t, startTest(t, admin.b, forge), e.opts()), forge)
	if r.Claims == nil || r.Claims.Subject != "4711" || r.Claims.Email != email {
		t.Errorf("claims = %+v", r.Claims)
	}
	if n := e.memberCount(t, email); n != 0 {
		t.Errorf("%d members created by a test", n)
	}

	workspace := e.createGoogle(t, google, "example.com")
	hosted := e.test(t, google, admin.b, workspace, map[string]any{"sub": "sub-" + email, "email": email, "hd": "example.com"})
	wantVerdict(t, hosted, "provision", email, "")
	if hosted.Claims == nil || hosted.Claims.Hd == nil || *hosted.Claims.Hd != "example.com" {
		t.Errorf("claims = %+v, want the hosted domain", hosted.Claims)
	}
	wantVerdict(t, e.test(t, google, admin.b, workspace, map[string]any{"sub": "sub-" + email, "email": email}), "refuse", "", "email_not_allowed")
	_, invited := e.inviteTo(t, uniqueEmail(), "", "")
	wantVerdict(t, e.test(t, google, admin.b, workspace, map[string]any{"sub": "sub-i", "email": string(invited.Email)}), "activate_invitation", string(invited.Email), "")
}

func TestATestSignInOfAnEnforcedDomainNamesTheProviderToUse(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := startFresh(t)
	// A domain of its own: enforcing the admin's would end their session.
	corp := func(p *provider) { p.domains = []string{"corp.example"} }
	tested := e.forged(t, idp, corp)
	enforcedTo := e.forged(t, idp, corp)
	admin := e.instanceAdmin(t)
	enforce(t, e.session(t), "corp.example", enforcedTo)

	r := e.test(t, idp, admin.b, tested, map[string]any{"sub": "s", "email": "someone@corp.example"})
	wantVerdict(t, r, "refuse", "", "sso_required")
	if r.Verdict.Provider == nil || *r.Verdict.Provider != enforcedTo {
		t.Errorf("the verdict names %v, want %s", r.Verdict.Provider, enforcedTo)
	}
}

func TestATestSignInThatFailsBeforeClaimsKeepsItsCode(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	admin := e.instanceAdmin(t)
	wrongSecret := e.forged(t, idp, func(p *provider) { p.clientSecret = "not-the-secret" })
	slug := e.forged(t, idp, nil)
	e.setEnabled(t, slug, false)

	failed := result(t, admin.b, admin.b.Visit(t, startTest(t, admin.b, wrongSecret), e.opts()), wrongSecret)
	wantVerdict(t, failed, "refuse", "", "sso_failed")
	if failed.Claims != nil || failed.RequiredGroups != nil || len(failed.Grants) != 0 {
		t.Errorf("a test without a person judged one: %+v", failed)
	}

	// The identity provider sends the browser back with an error of its own.
	u, err := url.Parse(startTest(t, admin.b, slug))
	if err != nil {
		t.Fatal(err)
	}
	refused := e.srv.URL + "/sso/" + slug + "/callback?error=access_denied&state=" + url.QueryEscape(u.Query().Get("state"))
	wantVerdict(t, result(t, admin.b, admin.b.Visit(t, refused, e.opts()), slug), "refuse", "", "idp_error")
	if len(e.srv.Logs.Find("test sign-in failed")) != 2 || len(e.srv.Logs.Find("single sign-on failed")) != 0 {
		t.Error("the failures are not logged as those of tests")
	}

	// The state is spent, and a disabled provider answers nothing else.
	if v := admin.b.Visit(t, refused, e.opts()); v.Status != http.StatusNotFound {
		t.Errorf("the answer given again ended at %s (%d), want 404", v.URL, v.Status)
	}
}

func TestATestSignInIsJudgedOnlyInTheSessionThatStartedIt(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	admin, other := e.instanceAdmin(t), e.instanceAdmin(t)
	held := func() string {
		idp.NextClaims(map[string]any{"email": uniqueEmail()})
		o := e.opts()
		o.Stop = func(u *url.URL) bool { return strings.HasPrefix(u.Path, "/sso/complete/") }
		v := admin.b.Visit(t, startTest(t, admin.b, slug), o)
		if !strings.HasPrefix(v.URL.Path, "/sso/complete/") {
			t.Fatalf("the test reached %s before completing", v.URL)
		}
		return v.URL.String()
	}

	for name, complete := range map[string]func(next string) testkit.Visit{
		"another browser": func(next string) testkit.Visit { return other.b.Visit(t, next, e.opts()) },
		"another session in the same browser": func(next string) testkit.Visit {
			mine := admin.b.Cookie(management.SessionCookie)
			admin.b.SetCookie(management.SessionCookie, other.b.Cookie(management.SessionCookie))
			defer admin.b.SetCookie(management.SessionCookie, mine)
			return admin.b.Visit(t, next, e.opts())
		},
	} {
		t.Run(name, func(t *testing.T) {
			r := result(t, admin.b, complete(held()), slug)
			wantVerdict(t, r, "refuse", "", "attempt_mismatch")
			if r.Claims != nil {
				t.Errorf("the claims were kept: %+v", r.Claims)
			}
		})
	}
}

func TestTheResultOfATestSignInIsReadByWhoStartedItForTenMinutes(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	c := testkit.Clock()
	e := startOn(t, testkit.FreshPool(t), testkit.WithClock(c))
	slug, another := e.forged(t, idp, nil), e.forged(t, idp, nil)
	admin, other, member := e.instanceAdmin(t), e.instanceAdmin(t), e.passwordMember(t)
	idp.NextClaims(map[string]any{"email": uniqueEmail()})
	v := admin.b.Visit(t, startTest(t, admin.b, slug), e.opts())
	test := testOf(t, v, slug)
	read := func(b *testkit.Browser, slug, test string) int {
		t.Helper()
		res, err := b.GetTestSignInWithResponse(t.Context(), slug, test)
		if err != nil {
			t.Fatal(err)
		}
		return res.StatusCode()
	}

	for what, tc := range map[string]struct {
		b          *testkit.Browser
		slug, test string
		want       int
	}{
		"another instance admin": {other.b, slug, test, http.StatusNotFound},
		"a member":               {member.b, slug, test, http.StatusForbidden},
		"at another provider":    {admin.b, another, test, http.StatusNotFound},
		"at no provider":         {admin.b, "nowhere", test, http.StatusNotFound},
		"no identifier":          {admin.b, slug, "x", http.StatusNotFound},
		"whoever started it":     {admin.b, slug, test, http.StatusOK},
	} {
		if got := read(tc.b, tc.slug, tc.test); got != tc.want {
			t.Errorf("read by %s = %d, want %d", what, got, tc.want)
		}
	}
	if res, err := member.b.StartTestSignInWithResponse(t.Context(), slug); err != nil || res.StatusCode() != http.StatusForbidden {
		t.Errorf("a test started by a member = %v, %d, want 403", err, res.StatusCode())
	}
	if res, err := e.admin.StartTestSignInWithResponse(t.Context(), slug); err != nil || res.StatusCode() != http.StatusForbidden {
		t.Errorf("a test started with a token = %v, %d, want 403", err, res.StatusCode())
	}

	purge := func() int {
		t.Helper()
		if err := e.srv.Tick(t, worker.AuthRetentionName); err != nil {
			t.Fatal(err)
		}
		return int(testkit.Metric(t, e.srv.Scrape(t), `flagnetic_auth_purged_rows_total{kind="test_sign_ins"}`))
	}
	c.Advance(10*time.Minute - time.Second)
	if got, n := read(admin.b, slug, test), purge(); got != http.StatusOK || n != 0 {
		t.Errorf("just before it expires: read %d, %d purged", got, n)
	}
	c.Advance(time.Second)
	if got, n := read(admin.b, slug, test), purge(); got != http.StatusNotFound || n != 1 {
		t.Errorf("once expired: read %d, %d purged", got, n)
	}
}

// tests tests slug in b with the person holding email.
func (e featured) tests(t *testing.T, b *testkit.Browser, slug, email string) management.TestSignIn {
	t.Helper()
	e.next(email)
	return result(t, b, b.Visit(t, startTest(t, b, slug), e.visit), slug)
}

func TestAProviderWhoseFeatureIsOffIsNotTested(t *testing.T) {
	eachProviderFeature(t, func(t *testing.T, e featured) {
		slug, admin, email := e.add(t), e.instanceAdmin(t), uniqueEmail()
		e.setEnabled(t, slug, false)
		r := e.tests(t, admin.b, slug, email)
		wantVerdict(t, r, "provision", email, "")

		e.switchFeature(t, false)
		started, err := admin.b.StartTestSignInWithResponse(t.Context(), slug)
		if err != nil {
			t.Fatal(err)
		}
		e.wantFeatureOff(t, "starting a test", started.StatusCode(), started.Body, started.ApplicationproblemJSON403)
		e.wantUnread(t, admin.b, slug, r.Id.String())
	})
}

func (e featured) wantFeatureOff(t *testing.T, what string, status int, body []byte, p *management.Problem) {
	t.Helper()
	wantRefused(t, what, status, body, p, http.StatusForbidden, "experimental_feature_disabled", "")
	if p != nil && (p.Feature == nil || *p.Feature != string(e.feature)) {
		t.Errorf("%s = %s, want it to name the feature", what, body)
	}
}

// wantUnread fails unless reading the result test is refused for the feature.
func (e featured) wantUnread(t *testing.T, b *testkit.Browser, slug, test string) {
	t.Helper()
	res, err := b.GetTestSignInWithResponse(t.Context(), slug, test)
	if err != nil {
		t.Fatal(err)
	}
	e.wantFeatureOff(t, "reading the result", res.StatusCode(), res.Body, res.ApplicationproblemJSON403)
}

func TestATestUnderWayWhenItsFeatureIsSwitchedOffJudgesNobody(t *testing.T) {
	e := providerFeatures[management.ExperimentalFeatureNameOauth2](t)
	slug, admin := e.add(t), e.instanceAdmin(t)
	// held runs a test as far as the path that begins with stop.
	held := func(t *testing.T, stop string) string {
		t.Helper()
		e.next(uniqueEmail())
		o := e.visit
		o.Stop = func(u *url.URL) bool { return strings.HasPrefix(u.Path, stop) }
		v := admin.b.Visit(t, startTest(t, admin.b, slug), o)
		if !strings.HasPrefix(v.URL.Path, stop) {
			t.Fatalf("the test reached %s, not %s", v.URL, stop)
		}
		return v.URL.String()
	}
	judgedNobody := func(t *testing.T, v testkit.Visit) {
		t.Helper()
		e.wantUnread(t, admin.b, slug, testOf(t, v, slug))
		e.switchFeature(t, true)
		r := result(t, admin.b, v, slug)
		wantVerdict(t, r, "refuse", "", "sso_failed")
		if r.Claims != nil || r.RequiredGroups != nil || len(r.Grants) != 0 {
			t.Errorf("the test judged somebody: %+v", r)
		}
	}

	for name, stop := range map[string]string{"before the answer": "/sso/" + slug + "/callback", "before it completes": "/sso/complete/"} {
		t.Run(name, func(t *testing.T) {
			next := held(t, stop)
			e.switchFeature(t, false)
			judgedNobody(t, admin.b.Visit(t, next, e.visit))
		})
	}
	t.Run("while it completes", func(t *testing.T) {
		next := held(t, "/sso/complete/")
		var (
			wg   sync.WaitGroup
			done testkit.Visit
		)
		store := pgaccess.NewStore(e.pool)
		err := postgres.NewTransactor(e.pool).Within(t.Context(), func(ctx context.Context) error {
			if _, err := store.LockAuthSettings(ctx); err != nil {
				return err
			}
			wg.Go(func() { done = admin.b.Visit(t, next, e.visit) })
			// The test runs as far as the lock.
			time.Sleep(300 * time.Millisecond)
			return store.SwitchExperimentalFeature(ctx, access.FeatureOAuth2, false)
		})
		wg.Wait()
		if err != nil {
			t.Fatal(err)
		}
		judgedNobody(t, done)
	})
}

func TestATestSignInThatCannotStartSetsNoCookie(t *testing.T) {
	e := start(t)
	admin := e.instanceAdmin(t)
	// Nothing listens at the issuer: creating a provider does not ask it.
	slug := e.create(t, provider{issuer: "http://127.0.0.1:1", clientID: "client", clientSecret: "secret-of-the-client", domains: []string{"example.com"}})
	res, err := admin.b.StartTestSignInWithResponse(t.Context(), slug)
	if err != nil {
		t.Fatal(err)
	}
	wantProblem(t, "testing an unreachable provider", res.StatusCode(), res.Body, http.StatusBadGateway, "provider_unreachable")
	if admin.b.Cookie("flagnetic_sso") != "" {
		t.Error("an attempt cookie was set for a test that could not start")
	}

	// The same database behind a server that does not know its address.
	nowhere := testkit.StartServer(t, testkit.WithPool(e.pool))
	b := testkit.NewBrowser(t, nowhere.URL)
	b.SignIn(t, admin.Email, admin.Password)
	if res, err = b.StartTestSignInWithResponse(t.Context(), slug); err != nil {
		t.Fatal(err)
	}
	wantProblem(t, "testing without a base URL", res.StatusCode(), res.Body, http.StatusUnprocessableEntity, "base_url_required")
}

func TestATestSignInRefusesAnAddressNoMemberCanHave(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug, admin := e.forged(t, idp, nil), e.instanceAdmin(t)
	claims := map[string]any{"sub": "sub-" + uniqueEmail(), "email": "two words@example.com"}
	r := e.test(t, idp, admin.b, slug, claims)
	wantVerdict(t, r, "refuse", "", "sso_failed")
	if r.Claims == nil || r.Claims.Email != "two words@example.com" {
		t.Errorf("claims = %+v, want the address sent", r.Claims)
	}
	// As the sign-in does.
	idp.NextClaims(claims)
	b := testkit.NewBrowser(t, e.srv.URL)
	wantError(t, e.signIn(t, b, slug, "", e.opts()), b, "sso_failed")
}

func TestATestSignInWhoseAnswerCannotBeStoredKeepsItsCode(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug, admin := e.forged(t, idp, nil), e.instanceAdmin(t)
	// PostgreSQL stores no text with a NUL in it, so the claims are verified
	// and then cannot be kept for the completion.
	r := e.test(t, idp, admin.b, slug, map[string]any{"sub": "s", "email": uniqueEmail(), "name": "Ada\x00Lovelace"})
	wantVerdict(t, r, "refuse", "", "sso_failed")
	if r.Claims != nil || len(e.srv.Logs.Find("test sign-in failed")) != 1 || len(e.srv.Logs.Find("single sign-on failed")) != 0 {
		t.Errorf("the failure is not kept and logged as a test's: %+v", r)
	}
}
