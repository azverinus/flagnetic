package management_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	"github.com/azverinus/flagnetic/internal/domain/access"
	flaghttp "github.com/azverinus/flagnetic/internal/infra/in/http"
	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/secret"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// sensitivePath is served only in these tests, by an operation that needs a
// recent sign-in.
const sensitivePath = "/test/sensitive"

func withSensitiveOperation(t *testing.T, c clock.Clock) testkit.ServerOption {
	t.Helper()
	store := pgaccess.NewStore(testkit.Pool(t))
	handlers := management.Handlers{
		AuthenticateToken: appaccess.NewAuthenticateToken(store, appaccess.NewTokenUses(store), c),
		AuthenticateSession: appaccess.NewAuthenticateSession(store, store, c,
			secret.NewKeyring(secret.New(testkit.SecretKey)).Key(secret.UseSessionCookie)),
	}
	op := access.Operation{Name: "sensitive", Requirement: access.RequireMember, SessionRequired: true, RecentAuthRequired: true}
	return testkit.WithRoute("POST "+sensitivePath, func(edge *flaghttp.Server) http.Handler {
		return management.SeamFor(edge, handlers, op, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusNoContent)
		}), management.Options{Clock: c})
	})
}

// sensitive performs the operation through b and returns its status and the
// code it was refused with.
func sensitive(t *testing.T, b *testkit.Browser) (int, string) {
	t.Helper()
	res, body := b.Do(t, http.MethodPost, sensitivePath, "", "")
	var p management.Problem
	if body != "" {
		if err := json.Unmarshal([]byte(body), &p); err != nil {
			t.Fatalf("POST %s = %d %s", sensitivePath, res.StatusCode, body)
		}
	}
	return res.StatusCode, p.Code
}

func wantSensitive(t *testing.T, b *testkit.Browser, when string, status int, code string) {
	t.Helper()
	if got, gotCode := sensitive(t, b); got != status || gotCode != code {
		t.Errorf("%s: the operation = %d %q, want %d %q", when, got, gotCode, status, code)
	}
}

func reauthenticate(t *testing.T, b *testkit.Browser, password string) *management.ReauthenticateResponse {
	t.Helper()
	res, err := b.ReauthenticateWithResponse(t.Context(), management.Reauthentication{Password: &password})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func TestAnOperationNeedingARecentSignInAcceptsItForTenMinutes(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), withSensitiveOperation(t, c))
	m := testkit.NewMember(t, testkit.Pool(t))
	b := signedIn(t, srv, m)
	signedInAt := c.Now()

	wantSensitive(t, b, "just signed in", http.StatusNoContent, "")
	c.Advance(10 * time.Minute)
	wantSensitive(t, b, "ten minutes after signing in", http.StatusNoContent, "")
	c.Advance(time.Second)
	wantSensitive(t, b, "a second later", http.StatusForbidden, "reauthentication_required")
	wantSignedIn(t, b, "the refused session")

	if got := currentOf(t, mySessions(t, b)); !got.AuthenticatedAt.Equal(signedInAt) {
		t.Errorf("authenticated_at = %v, want the sign-in at %v: using a session proves nothing", got.AuthenticatedAt, signedInAt)
	}
}

func TestAnAPITokenNeverPassesForARecentSignIn(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), withSensitiveOperation(t, c))
	m := testkit.NewMember(t, testkit.Pool(t))
	token := testkit.PersonalToken(t, testkit.Pool(t), m.ID, "script", access.AllScopes()...)
	script := testkit.NewBrowser(t, srv.URL)
	script.Header.Set("Authorization", "Bearer "+token)

	wantSensitive(t, script, "a token", http.StatusForbidden, "session_required")
	res := reauthenticate(t, script, m.Password)
	refusedWith(t, "re-authenticating with a token", res.StatusCode(), res.Body, res.ApplicationproblemJSON403, "session_required", "", "")
}

func TestThePasswordReauthenticatesTheSessionItIsGivenIn(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), withSensitiveOperation(t, c))
	m := testkit.NewMember(t, testkit.Pool(t))
	b, other := signedIn(t, srv, m), signedIn(t, srv, m)
	signedInAt := c.Now()
	cookie := b.Cookie(management.SessionCookie)
	c.Advance(time.Hour)

	if res := reauthenticate(t, b, m.Password); res.StatusCode() != http.StatusNoContent {
		t.Fatalf("POST /me/reauthenticate = %d %s, want 204", res.StatusCode(), res.Body)
	}
	if b.Cookie(management.SessionCookie) != cookie {
		t.Error("re-authenticating replaced the session")
	}
	wantSensitive(t, b, "re-authenticated", http.StatusNoContent, "")
	wantSensitive(t, other, "another device of the member", http.StatusForbidden, "reauthentication_required")
	sessions := mySessions(t, b)
	if got := currentOf(t, sessions); len(sessions) != 2 || !got.AuthenticatedAt.Equal(c.Now()) || !got.CreatedAt.Equal(signedInAt) {
		t.Errorf("sessions = %+v, want the two there were, this one opened at %v and authenticated at %v", sessions, signedInAt, c.Now())
	}
	c.Advance(10*time.Minute + time.Second)
	wantSensitive(t, b, "ten minutes after re-authenticating", http.StatusForbidden, "reauthentication_required")

	entries := auditOf(t, srv, "auth.reauthenticated", m.ID.String())
	if len(entries) != 1 || entries[0].Actor.MemberId == nil || entries[0].Actor.MemberId.String() != m.ID.String() {
		t.Fatalf("auth.reauthenticated entries = %+v, want one by the member", entries)
	}
	if after := entries[0].After.(map[string]any); after["email"] != m.Email || after["method"] != "local" {
		t.Errorf("entry after = %v, want the email and the method local", after)
	}
}

func TestAWrongPasswordDoesNotReauthenticateAndCountsTowardsTheLockout(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), withSensitiveOperation(t, c), trustLoopback())
	m := testkit.NewMember(t, testkit.Pool(t))
	addr := someAddress()
	b := fromAddress(t, srv, addr)
	b.SignIn(t, m.Email, m.Password)
	c.Advance(time.Hour)

	// Four failures, then the right password, which ends the count.
	for range 4 {
		res := reauthenticate(t, b, wrongPassword)
		refusedWith(t, "a wrong password", res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "invalid_credentials", "/password", "invalid_credentials")
	}
	wantSensitive(t, b, "after wrong passwords", http.StatusForbidden, "reauthentication_required")
	if res := reauthenticate(t, b, m.Password); res.StatusCode() != http.StatusNoContent {
		t.Fatalf("the right password = %d %s, want 204", res.StatusCode(), res.Body)
	}
	for range 5 {
		res := reauthenticate(t, b, wrongPassword)
		refusedWith(t, "a wrong password", res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "invalid_credentials", "/password", "invalid_credentials")
	}
	if locked := auditOf(t, srv, "auth.locked_out", m.ID.String()); len(locked) != 1 {
		t.Errorf("auth.locked_out entries = %d, want 1 once the fifth failure locks the email", len(locked))
	}
	res := reauthenticate(t, b, m.Password)
	if p := res.ApplicationproblemJSON429; p == nil || p.Code != "locked" {
		t.Errorf("the right password while locked = %d %s, want 429 locked", res.StatusCode(), res.Body)
	}
	if status, code, _ := signInAs(t, fromAddress(t, srv, addr), m.Email, m.Password); status != http.StatusTooManyRequests || code != "locked" {
		t.Errorf("sign-in from the same source while locked = %d %s, want 429 locked: the failures are a sign-in's", status, code)
	}
	wantSignedIn(t, b, "the device that guessed")
	if entries := auditOf(t, srv, "auth.reauthenticated", m.ID.String()); len(entries) != 1 {
		t.Errorf("auth.reauthenticated entries = %d, want only the right password's", len(entries))
	}
}

func TestAReauthenticationBodyOver8KiBIsRefused(t *testing.T) {
	srv := testkit.StartServer(t)
	b := signedIn(t, srv, testkit.NewMember(t, testkit.Pool(t)))
	res, err := b.ReauthenticateWithBodyWithResponse(t.Context(), "application/json",
		strings.NewReader(`{"password":"`+strings.Repeat("x", 8<<10)+`"}`))
	if err != nil {
		t.Fatal(err)
	}
	refusedWith(t, "an 8 KiB body", res.StatusCode(), res.Body, res.ApplicationproblemJSON413, "request_too_large", "", "")
}
