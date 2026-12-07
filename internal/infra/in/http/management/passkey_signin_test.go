package management_test

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// beginPasskeySignIn returns the request options b, who typed no email, is
// answered with.
func beginPasskeySignIn(t *testing.T, b *testkit.Browser) json.RawMessage {
	t.Helper()
	res := do(b.BeginPasskeySignInWithResponse(t.Context(), management.PasskeySignInStart{}))
	if res.JSON200 == nil {
		t.Fatalf("POST /auth/passkey/options = %d: %s", res.StatusCode(), res.Body)
	}
	return *res.JSON200
}

func answerPasskeySignIn(t *testing.T, b *testkit.Browser, credential json.RawMessage) *management.SignInWithPasskeyResponse {
	t.Helper()
	return do(b.SignInWithPasskeyWithResponse(t.Context(), management.PasskeySignIn{Credential: credential}))
}

func TestAPasskeyAloneSignsItsMemberIn(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	device := testkit.NewSecurityKey(passkeyOrigin)
	p := registerPasskey(t, signedIn(t, srv, m), device, "YubiKey")
	c.Advance(time.Hour)

	b := testkit.NewBrowser(t, srv.URL)
	options := beginPasskeySignIn(t, b)
	var asked struct {
		RPID             string `json:"rpId"`
		UserVerification string
		AllowCredentials []any
	}
	if err := json.Unmarshal(options, &asked); err != nil || asked.RPID != "localhost" || asked.UserVerification != "required" || len(asked.AllowCredentials) != 0 {
		t.Errorf("the options = %s (%v), want a verified use of any passkey", options, err)
	}
	res := answerPasskeySignIn(t, b, device.Get(t, options))
	if res.JSON200 == nil || res.JSON200.Member == nil || res.JSON200.Member.Email != m.Email {
		t.Fatalf("POST /auth/passkey/sign-in = %d %s, want the member signed in", res.StatusCode(), res.Body)
	}
	if got := currentOf(t, mySessions(t, b)); got.Method != management.SessionMethodPasskey || got.Provider != nil || !got.AuthenticatedAt.Equal(c.Now()) {
		t.Errorf("the session = %+v, want one opened now by passkey", got)
	}
	if got := myPasskeys(t, b); got[0].LastUsedAt == nil || !got[0].LastUsedAt.Equal(c.Now()) {
		t.Errorf("last_used_at = %v, want now", got[0].LastUsedAt)
	}
	entries := auditOf(t, srv, "auth.signed_in", m.ID.String())
	if after := entries[0].After.(map[string]any); after["method"] != "passkey" || after["passkey_id"] != p.Id.String() || after["email"] != m.Email {
		t.Errorf("the latest auth.signed_in after = %v, want the method passkey and which", after)
	}
}

// wantNoSignIn fails unless res refused the passkey as a wrong password is
// refused, opening no session in b.
func wantNoSignIn(t *testing.T, name string, b *testkit.Browser, res *management.SignInWithPasskeyResponse) {
	t.Helper()
	refusedWith(t, name, res.StatusCode(), res.Body, res.ApplicationproblemJSON401, "invalid_credentials", "", "")
	if b.Cookie(management.SessionCookie) != "" || b.Cookie(management.SecureSessionCookie) != "" {
		t.Errorf("%s: a session cookie was set", name)
	}
}

// changeSettings stores the auth settings of in as change leaves them.
func (in smtpInstance) changeSettings(t *testing.T, change func(*management.AuthSettings)) {
	t.Helper()
	settings := getSettings(t, in.admin)
	change(&settings)
	putSettings(t, in.session(t), settings)
}

// enforce enforces domain to a provider it creates and returns its slug.
func (in smtpInstance) enforce(t *testing.T, domain string) string {
	t.Helper()
	body := corporate(providerSlug())
	body.Domains = &[]string{domain}
	corp := createProvider(t, in.session(t), body).Slug
	in.changeSettings(t, func(s *management.AuthSettings) {
		s.SsoEnforcedDomains = []management.SsoEnforcedDomain{{Domain: domain, Provider: corp}}
	})
	return corp
}

func passkeySignInOff(s *management.AuthSettings) { s.PasskeySignInEnabled = new(false) }

func TestTheEmailTypedBeforeAPasskeySignInTellsNothingOfItsMember(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	registerPasskey(t, signedIn(t, srv, m), device, "Laptop")

	for _, email := range []string{m.Email, newEmail()} {
		b := testkit.NewBrowser(t, srv.URL)
		res := do(b.BeginPasskeySignInWithResponse(t.Context(), management.PasskeySignInStart{Email: &email}))
		if res.JSON200 == nil || strings.Contains(string(res.Body), "allowCredentials") {
			t.Fatalf("options for %s = %d %s, want some that name no passkey", email, res.StatusCode(), res.Body)
		}
		if in := answerPasskeySignIn(t, b, device.Get(t, *res.JSON200)); in.JSON200 == nil || in.JSON200.Member.Email != m.Email {
			t.Errorf("signing in after typing %s = %d %s, want the holder of the passkey", email, in.StatusCode(), in.Body)
		}
	}
}

func TestAPasskeyThatProvesNothingSignsNobodyIn(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	owner := signedIn(t, srv, m)
	p := registerPasskey(t, owner, device, "Laptop")
	// wantRecorded fails unless the member's failures are failed, the latest
	// for the passkey.
	wantRecorded := func(t *testing.T, failed int) {
		t.Helper()
		entries := auditOf(t, srv, "auth.sign_in_failed", m.ID.String())
		if len(entries) != failed {
			t.Fatalf("%d auth.sign_in_failed entries of the member, want %d", len(entries), failed)
		}
		if after := entries[0].After.(map[string]any); after["reason"] != "wrong_passkey" || after["method"] != "passkey" || after["passkey_id"] != p.Id.String() {
			t.Errorf("auth.sign_in_failed after = %v, want the wrong passkey and which", after)
		}
	}
	recorded := func(t *testing.T) int { return len(auditOf(t, srv, "auth.sign_in_failed", m.ID.String())) }

	for name, spoil := range map[string]func(*testkit.Authenticator){
		"another origin":          func(a *testkit.Authenticator) { a.Origin = "http://localhost.example:8080" },
		"another party":           func(a *testkit.Authenticator) { a.RPID = "example.com" },
		"an unverified user":      func(a *testkit.Authenticator) { a.UserVerified = false },
		"another kind of passkey": func(a *testkit.Authenticator) { a.BackupEligible, a.BackedUp = false, false },
	} {
		t.Run(name, func(t *testing.T) {
			b := testkit.NewBrowser(t, srv.URL)
			spoiled := *device
			spoil(&spoiled)
			before := recorded(t)
			wantNoSignIn(t, name, b, answerPasskeySignIn(t, b, spoiled.Get(t, beginPasskeySignIn(t, b))))
			wantRecorded(t, before+1)
		})
	}
	t.Run("a passkey nobody holds", func(t *testing.T) {
		b := testkit.NewBrowser(t, srv.URL)
		stray := testkit.NewSyncedAuthenticator(passkeyOrigin)
		stray.Create(t, beginRegistration(t, owner))
		wantNoSignIn(t, "a stray passkey", b, answerPasskeySignIn(t, b, stray.Get(t, beginPasskeySignIn(t, b))))
	})
	t.Run("a passkey that does not say whose it is", func(t *testing.T) {
		b := testkit.NewBrowser(t, srv.URL)
		var answer map[string]any
		if err := json.Unmarshal(device.Get(t, beginPasskeySignIn(t, b)), &answer); err != nil {
			t.Fatal(err)
		}
		delete(answer["response"].(map[string]any), "userHandle")
		nameless, err := json.Marshal(answer)
		if err != nil {
			t.Fatal(err)
		}
		wantNoSignIn(t, "no user handle", b, answerPasskeySignIn(t, b, nameless))
	})
	t.Run("no credential at all", func(t *testing.T) {
		b := testkit.NewBrowser(t, srv.URL)
		beginPasskeySignIn(t, b)
		wantNoSignIn(t, "an empty object", b, answerPasskeySignIn(t, b, json.RawMessage(`{}`)))
	})
	t.Run("an answer sent twice", func(t *testing.T) {
		b := testkit.NewBrowser(t, srv.URL)
		answer := device.Get(t, beginPasskeySignIn(t, b))
		if res := answerPasskeySignIn(t, b, answer); res.JSON200 == nil {
			t.Fatalf("the first = %d %s, want 200", res.StatusCode(), res.Body)
		}
		before := recorded(t)
		again := answerPasskeySignIn(t, b, answer)
		refusedWith(t, "the second", again.StatusCode(), again.Body, again.ApplicationproblemJSON401, "invalid_credentials", "", "")
		wantRecorded(t, before+1)
	})
	t.Run("an answer from another browser", func(t *testing.T) {
		began, other := testkit.NewBrowser(t, srv.URL), testkit.NewBrowser(t, srv.URL)
		answer := device.Get(t, beginPasskeySignIn(t, began))
		before := recorded(t)
		wantNoSignIn(t, "no ceremony", other, answerPasskeySignIn(t, other, answer))
		beginPasskeySignIn(t, other)
		wantNoSignIn(t, "another ceremony", other, answerPasskeySignIn(t, other, answer))
		wantRecorded(t, before+2)
	})
	t.Run("an answer to another ceremony", func(t *testing.T) {
		answer := device.Get(t, beginReauthentication(t, owner))
		res := answerPasskeySignIn(t, owner, answer)
		refusedWith(t, "a re-authentication", res.StatusCode(), res.Body, res.ApplicationproblemJSON401, "invalid_credentials", "", "")
	})
	t.Run("a challenge of five minutes ago", func(t *testing.T) {
		b := testkit.NewBrowser(t, srv.URL)
		answer := device.Get(t, beginPasskeySignIn(t, b))
		before := recorded(t)
		c.Advance(5 * time.Minute)
		wantNoSignIn(t, "the late answer", b, answerPasskeySignIn(t, b, answer))
		wantRecorded(t, before+1)
	})
}

func TestACopyOfADeviceBoundPasskeySignsNobodyIn(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	device := testkit.NewSecurityKey(passkeyOrigin)
	p := registerPasskey(t, signedIn(t, srv, m), device, "YubiKey")
	copied := *device
	signIn := func(a *testkit.Authenticator) (*testkit.Browser, *management.SignInWithPasskeyResponse) {
		b := testkit.NewBrowser(t, srv.URL)
		return b, answerPasskeySignIn(t, b, a.Get(t, beginPasskeySignIn(t, b)))
	}
	for range 2 {
		if _, res := signIn(device); res.JSON200 == nil {
			t.Fatalf("the original = %d %s, want 200", res.StatusCode(), res.Body)
		}
	}
	b, res := signIn(&copied)
	wantNoSignIn(t, "the copy, behind the original", b, res)
	logged := srv.Logs.Find("passkey refused: its signature count did not grow, so a copy of it may be in use")
	if len(logged) != 1 || logged[0].Attrs["passkey_id"] != p.Id.String() {
		t.Errorf("logged %+v, want one record naming the passkey", logged)
	}
	if entries := auditOf(t, srv, "auth.sign_in_failed", m.ID.String()); len(entries) != 1 || entries[0].After.(map[string]any)["reason"] != "passkey_copied" {
		t.Errorf("auth.sign_in_failed entries = %+v, want one for the copy", entries)
	}
	if _, res = signIn(device); res.JSON200 == nil {
		t.Errorf("the original after its copy = %d %s, want 200", res.StatusCode(), res.Body)
	}
}

func TestFailedPasskeySignInsThrottleTheAddressAndLockNoEmail(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), trustLoopback(), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	registerPasskey(t, signedIn(t, srv, m), device, "Laptop")
	b := fromAddress(t, srv, someAddress())
	unverified := *device
	unverified.UserVerified = false
	for range 10 { // more than lock an email when they are wrong passwords
		wantNoSignIn(t, "an unverified user", b, answerPasskeySignIn(t, b, unverified.Get(t, beginPasskeySignIn(t, b))))
	}
	// A passkey that proves its member counts nothing against the address.
	if res := answerPasskeySignIn(t, b, device.Get(t, beginPasskeySignIn(t, b))); res.JSON200 == nil {
		t.Fatalf("the passkey = %d %s, want 200", res.StatusCode(), res.Body)
	}
	for range access.SourceFailureLimit - 10 {
		res := answerPasskeySignIn(t, b, json.RawMessage(`{}`))
		refusedWith(t, "no credential", res.StatusCode(), res.Body, res.ApplicationproblemJSON401, "invalid_credentials", "", "")
	}
	res := answerPasskeySignIn(t, b, device.Get(t, beginPasskeySignIn(t, b)))
	refusedWith(t, "past the throttle", res.StatusCode(), res.Body, res.ApplicationproblemJSON429, "rate_limited", "", "")
	if res.ApplicationproblemJSON429.RetryAfter == nil || res.HTTPResponse.Header.Get("Retry-After") == "" {
		t.Errorf("past the throttle = %s, want when to try again", res.Body)
	}
	elsewhere := fromAddress(t, srv, someAddress())
	givePassword(t, elsewhere, m.Email, m.Password, owesSecondFactor)
	confirmWith(t, elsewhere, device)
}

func TestAPasskeySignsInAnActiveMemberOnly(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	admin := testkit.InstanceAdminSession(t, srv)
	m := testkit.NewMember(t, testkit.Pool(t))
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	registerPasskey(t, signedIn(t, srv, m), device, "Laptop")
	clearPassword(t, m)
	if res := do(admin.DeactivateMemberWithResponse(t.Context(), m.ID.String())); res.JSON200 == nil {
		t.Fatalf("deactivating = %d %s", res.StatusCode(), res.Body)
	}
	b := testkit.NewBrowser(t, srv.URL)
	res := answerPasskeySignIn(t, b, device.Get(t, beginPasskeySignIn(t, b)))
	refusedWith(t, "a deactivated member", res.StatusCode(), res.Body, res.ApplicationproblemJSON403, "member_deactivated", "", "")
	if b.Cookie(management.SessionCookie) != "" {
		t.Error("a deactivated member was given a session cookie")
	}
	if entries := auditOf(t, srv, "auth.sign_in_failed", m.ID.String()); len(entries) != 1 || entries[0].After.(map[string]any)["reason"] != "deactivated" {
		t.Errorf("auth.sign_in_failed entries = %+v, want one for the deactivation", entries)
	}

	// The passkey is a way in, so reactivating invites nobody again.
	back := do(admin.ReactivateMemberWithResponse(t.Context(), m.ID.String()))
	if back.JSON200 == nil || back.JSON200.Member.Status != management.MemberStatusActive || back.JSON200.Invitation != nil {
		t.Fatalf("reactivating a holder of a passkey = %d %s, want them active and not invited", back.StatusCode(), back.Body)
	}
	if res = answerPasskeySignIn(t, b, device.Get(t, beginPasskeySignIn(t, b))); res.JSON200 == nil {
		t.Errorf("once reactivated = %d %s, want 200", res.StatusCode(), res.Body)
	}
}

func TestAMemberInvitedAgainIsNotSignedInByTheirPasskey(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	m := testkit.NewMember(t, in.pool)
	device := testkit.NewSyncedAuthenticator(smtpBaseURL)
	registerPasskey(t, signedIn(t, in.srv, m), device, "Laptop")
	in.clearPassword(t, m)
	if res := do(in.admin.DeactivateMemberWithResponse(t.Context(), m.ID.String())); res.JSON200 == nil {
		t.Fatalf("deactivating = %d %s", res.StatusCode(), res.Body)
	}
	in.changeSettings(t, passkeySignInOff)
	back := do(in.session(t).ReactivateMemberWithResponse(t.Context(), m.ID.String()))
	if back.JSON200 == nil || back.JSON200.Member.Status != management.MemberStatusInvited || back.JSON200.Invitation == nil {
		t.Fatalf("reactivating while passkeys sign nobody in = %d %s, want them invited again", back.StatusCode(), back.Body)
	}
	recordLink(t, back.JSON200)
	in.changeSettings(t, func(s *management.AuthSettings) { s.PasskeySignInEnabled = new(true) })
	b := testkit.NewBrowser(t, in.srv.URL)
	wantNoSignIn(t, "an invited member", b, answerPasskeySignIn(t, b, device.Get(t, beginPasskeySignIn(t, b))))
}

func TestPasskeySignInIsRefusedInAnEnforcedDomain(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	m := testkit.NewMember(t, in.pool, testkit.WithEmail("ann@corp.example"))
	device := testkit.NewSyncedAuthenticator(smtpBaseURL)
	registerPasskey(t, signedIn(t, in.srv, m), device, "Laptop")
	corp := in.enforce(t, "corp.example")

	b := testkit.NewBrowser(t, in.srv.URL)
	begin := do(b.BeginPasskeySignInWithResponse(t.Context(), management.PasskeySignInStart{Email: new("Nobody@Corp.example")}))
	refusedWith(t, "options for an email in the domain", begin.StatusCode(), begin.Body, begin.ApplicationproblemJSON403, "sso_required", "", "")
	if got := begin.ApplicationproblemJSON403.Provider; got == nil || *got != corp {
		t.Errorf("options for an email in the domain = %s, want the provider %s", begin.Body, corp)
	}
	res := answerPasskeySignIn(t, b, device.Get(t, beginPasskeySignIn(t, b)))
	refusedWith(t, "a passkey of the domain", res.StatusCode(), res.Body, res.ApplicationproblemJSON403, "sso_required", "", "")
	if got := res.ApplicationproblemJSON403.Provider; got == nil || *got != corp {
		t.Errorf("a passkey of the domain = %s, want the provider %s", res.Body, corp)
	}
	if b.Cookie(management.SecureSessionCookie) != "" {
		t.Error("a session cookie was set")
	}
}

func TestSwitchingPasskeySignInOffRefusesItAndEndsItsSessions(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	m := testkit.NewMember(t, in.pool)
	device := testkit.NewSyncedAuthenticator(smtpBaseURL)
	byPassword := signedIn(t, in.srv, m)
	registerPasskey(t, byPassword, device, "Laptop")
	byPasskey, late := testkit.NewBrowser(t, in.srv.URL), testkit.NewBrowser(t, in.srv.URL)
	if res := answerPasskeySignIn(t, byPasskey, device.Get(t, beginPasskeySignIn(t, byPasskey))); res.JSON200 == nil {
		t.Fatalf("signing in = %d %s, want 200", res.StatusCode(), res.Body)
	}
	answer := device.Get(t, beginPasskeySignIn(t, late))
	in.changeSettings(t, passkeySignInOff)

	begin := do(late.BeginPasskeySignInWithResponse(t.Context(), management.PasskeySignInStart{}))
	refusedWith(t, "options", begin.StatusCode(), begin.Body, begin.ApplicationproblemJSON403, "passkey_sign_in_disabled", "", "")
	res := answerPasskeySignIn(t, late, answer)
	refusedWith(t, "the passkey", res.StatusCode(), res.Body, res.ApplicationproblemJSON403, "passkey_sign_in_disabled", "", "")
	if got := do(byPasskey.GetMeWithResponse(t.Context())); got.StatusCode() != http.StatusUnauthorized {
		t.Errorf("the session a passkey opened = %d, want 401", got.StatusCode())
	}
	wantSignedIn(t, byPassword, "the session a password opened")
	// The switch is about signing in: the passkey still proves who is there.
	reauthenticateWithPasskey(t, byPassword, device)
}

func TestAMemberKeepsAPasskeyAloneWhileItSignsThemIn(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	m := testkit.NewMember(t, in.pool)
	device := testkit.NewSyncedAuthenticator(smtpBaseURL)
	b := signedIn(t, in.srv, m)
	removePassword := func() *management.RemoveMyPasswordResponse { return do(b.RemoveMyPasswordWithResponse(t.Context())) }
	res := removePassword()
	refusedWith(t, "with nothing else", res.StatusCode(), res.Body, res.ApplicationproblemJSON409, "last_auth_method", "", "")
	p := registerPasskey(t, b, device, "Laptop")
	in.changeSettings(t, passkeySignInOff)
	res = removePassword()
	refusedWith(t, "with a passkey that signs nobody in", res.StatusCode(), res.Body, res.ApplicationproblemJSON409, "last_auth_method", "", "")
	in.changeSettings(t, func(s *management.AuthSettings) { s.PasskeySignInEnabled = new(true) })
	if res = removePassword(); res.StatusCode() != http.StatusNoContent {
		t.Fatalf("with a passkey = %d %s, want 204", res.StatusCode(), res.Body)
	}

	b = testkit.NewBrowser(t, in.srv.URL)
	if in := answerPasskeySignIn(t, b, device.Get(t, beginPasskeySignIn(t, b))); in.JSON200 == nil {
		t.Fatalf("signing in without a password = %d %s, want 200", in.StatusCode(), in.Body)
	}
	last := do(b.RemoveMyPasskeyWithResponse(t.Context(), p.Id.String()))
	refusedWith(t, "removing the passkey", last.StatusCode(), last.Body, last.ApplicationproblemJSON409, "last_auth_method", "", "")
}

func TestAPasskeyIsNoWayInWhileTheInstanceHasNoAddressForIt(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	admin := testkit.InstanceAdminSession(t, srv)
	staying, leaving := testkit.NewMember(t, testkit.Pool(t)), testkit.NewMember(t, testkit.Pool(t))
	open := signedIn(t, srv, staying)
	registerPasskey(t, open, testkit.NewSyncedAuthenticator(passkeyOrigin), "Laptop")
	registerPasskey(t, signedIn(t, srv, leaving), testkit.NewSyncedAuthenticator(passkeyOrigin), "Laptop")
	clearPassword(t, leaving)
	if res := do(admin.DeactivateMemberWithResponse(t.Context(), leaving.ID.String())); res.JSON200 == nil {
		t.Fatalf("deactivating = %d %s", res.StatusCode(), res.Body)
	}

	// The same instance, started again without its base URL.
	bare := testkit.StartServer(t, withPasskeys())
	still := testkit.NewBrowser(t, bare.URL)
	still.SetCookie(management.SecureSessionCookie, open.Cookie(management.SessionCookie))
	still.SetCookie(management.SessionCookie, open.Cookie(management.SessionCookie))
	res := do(still.RemoveMyPasswordWithResponse(t.Context()))
	refusedWith(t, "removing the password", res.StatusCode(), res.Body, res.ApplicationproblemJSON409, "last_auth_method", "", "")
	back := do(testkit.InstanceAdminSession(t, bare).ReactivateMemberWithResponse(t.Context(), leaving.ID.String()))
	if back.JSON200 == nil || back.JSON200.Member.Status != management.MemberStatusInvited || back.JSON200.Invitation == nil {
		t.Fatalf("reactivating the holder of a passkey alone = %d %s, want them invited again", back.StatusCode(), back.Body)
	}
	recordLink(t, back.JSON200)
}

func TestThePasskeySignInSettingIsKeptWhenAChangeLeavesItOut(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	available := func() bool {
		t.Helper()
		res := do(testkit.NewBrowser(t, in.srv.URL).GetAuthMethodsWithResponse(t.Context(), nil))
		if res.JSON200 == nil {
			t.Fatalf("GET /auth/methods = %d %s", res.StatusCode(), res.Body)
		}
		return res.JSON200.PasskeySignInAvailable
	}
	if got := getSettings(t, in.admin).PasskeySignInEnabled; got == nil || !*got || !available() {
		t.Fatalf("passkey_sign_in_enabled = %v at first, want true, and available", got)
	}
	in.changeSettings(t, passkeySignInOff)
	in.changeSettings(t, func(s *management.AuthSettings) { s.PasskeySignInEnabled, s.PasswordMinLength = nil, 14 })
	if got := getSettings(t, in.admin); got.PasskeySignInEnabled == nil || *got.PasskeySignInEnabled || got.PasswordMinLength != 14 || available() {
		t.Errorf("settings = %+v, want passkey sign-in still off, and not available", got)
	}
	var switched []any
	for _, e := range smtpAudit(t, in.admin, "auth_settings.updated") {
		switched = append(switched, e.Before.(map[string]any)["passkey_sign_in_enabled"], e.After.(map[string]any)["passkey_sign_in_enabled"])
	}
	if !slices.Equal(switched, []any{false, false, true, false}) {
		t.Errorf("passkey_sign_in_enabled before and after, newest first = %v", switched)
	}
}

func TestTurningLocalLoginOffTakesAPasskeyThatSignsTheInstanceAdminIn(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	b := signedIn(t, in.srv, in.member)
	put := func(b *testkit.Browser, change func(*management.AuthSettings)) *management.UpdateAuthSettingsResponse {
		settings := getSettings(t, in.admin)
		change(&settings)
		return do(b.UpdateAuthSettingsWithResponse(t.Context(), settings))
	}
	localOff := func(s *management.AuthSettings) { s.LocalLoginEnabled = false }
	res := put(b, localOff)
	refusedWith(t, "holding no passkey", res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "identity_required", "", "")
	device := testkit.NewSyncedAuthenticator(smtpBaseURL)
	registerPasskey(t, b, device, "Laptop")
	res = put(b, func(s *management.AuthSettings) { localOff(s); passkeySignInOff(s) })
	refusedWith(t, "turning both off", res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "identity_required", "", "")
	if res = put(b, localOff); res.JSON200 == nil {
		t.Fatalf("holding a passkey = %d %s, want 200", res.StatusCode(), res.Body)
	}

	b = testkit.NewBrowser(t, in.srv.URL)
	if in := answerPasskeySignIn(t, b, device.Get(t, beginPasskeySignIn(t, b))); in.JSON200 == nil {
		t.Fatalf("the passkey while local login is off = %d %s, want 200", in.StatusCode(), in.Body)
	}
	res = put(b, passkeySignInOff)
	refusedWith(t, "turning off the last way in", res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "identity_required", "", "")
}

func TestPasskeySignInTakesSmallJSONOnly(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	large := `{"email":"` + strings.Repeat("a", 8192) + `"}`
	secret := strings.Repeat("a", 43)
	for _, path := range []string{"/auth/passkey/options", "/auth/passkey/sign-in", "/auth/invitations/" + secret + "/passkey/options", "/auth/invitations/" + secret + "/passkey"} {
		for _, tt := range []struct {
			contentType, body string
			want              int
		}{
			{"application/x-www-form-urlencoded", "{}", http.StatusUnsupportedMediaType},
			{"text/plain", "{}", http.StatusUnsupportedMediaType},
			{"application/json", large, http.StatusRequestEntityTooLarge},
		} {
			res, err := http.Post(srv.URL+"/api/v1"+path, tt.contentType, strings.NewReader(tt.body)) //nolint:gosec,noctx // the test's own server
			if err != nil {
				t.Fatal(err)
			}
			_ = res.Body.Close()
			if res.StatusCode != tt.want {
				t.Errorf("POST %s with %d bytes of %s = %d, want %d", path, len(tt.body), tt.contentType, res.StatusCode, tt.want)
			}
		}
	}
}
