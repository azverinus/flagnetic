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

const (
	owesSecondFactor = "second_factor_required"
	owesEnrolment    = "passkey_enrolment_required"
)

// pendingOf returns the value of the cookie binding a pending sign-in to b.
func pendingOf(b *testkit.Browser) string {
	return b.Cookie(management.PendingCookie) + b.Cookie(management.SecurePendingCookie)
}

// wantOwed fails unless a right password was answered with what is still
// owed, a pending sign-in and no session.
func wantOwed(t *testing.T, b *testkit.Browser, status int, body []byte, p *management.Problem, code string) {
	t.Helper()
	if p == nil || p.Code != code {
		t.Fatalf("the right password = %d %s, want 401 %s", status, body, code)
	}
	testkit.RecordSecret(pendingOf(b))
	if pendingOf(b) == "" {
		t.Fatal("no pending sign-in is bound to the browser")
	}
	if got, _ := meStatus(t, b); got != http.StatusUnauthorized {
		t.Fatalf("GET /me with the password alone = %d, want 401", got)
	}
}

// givePassword signs in as m through b with their password, which is right and
// not enough: code is what they still owe.
func givePassword(t *testing.T, b *testkit.Browser, email, password, code string) {
	t.Helper()
	res := do(b.SignInWithResponse(t.Context(), management.SignInRequest{Email: email, Password: password}))
	wantOwed(t, b, res.StatusCode(), res.Body, res.ApplicationproblemJSON401, code)
}

func beginSecondFactor(t *testing.T, b *testkit.Browser) json.RawMessage {
	t.Helper()
	res := do(b.BeginSecondFactorWithResponse(t.Context(), management.PendingSignInStart{}))
	if res.JSON200 == nil {
		t.Fatalf("POST /auth/sign-in/second-factor/options = %d: %s", res.StatusCode(), res.Body)
	}
	return *res.JSON200
}

func answerSecondFactor(t *testing.T, b *testkit.Browser, credential json.RawMessage) *management.ConfirmSecondFactorResponse {
	t.Helper()
	return do(b.ConfirmSecondFactorWithResponse(t.Context(), management.PasskeySignIn{Credential: credential}))
}

// confirmWith finishes b's pending sign-in with the passkey on device.
func confirmWith(t *testing.T, b *testkit.Browser, device *testkit.Authenticator) {
	t.Helper()
	if res := answerSecondFactor(t, b, device.Get(t, beginSecondFactor(t, b))); res.JSON200 == nil {
		t.Fatalf("POST /auth/sign-in/second-factor = %d: %s", res.StatusCode(), res.Body)
	}
}

// confirmedIn returns a browser m is signed in on with their password and the
// passkey of theirs on device.
func confirmedIn(t *testing.T, srv *testkit.Server, m testkit.Member, device *testkit.Authenticator) *testkit.Browser {
	t.Helper()
	b := testkit.NewBrowser(t, srv.URL)
	givePassword(t, b, m.Email, m.Password, owesSecondFactor)
	confirmWith(t, b, device)
	return b
}

func beginEnrolment(t *testing.T, b *testkit.Browser) json.RawMessage {
	t.Helper()
	res := do(b.BeginPasskeyEnrolmentWithResponse(t.Context(), management.PendingSignInStart{}))
	if res.JSON200 == nil {
		t.Fatalf("POST /auth/sign-in/enrol/options = %d: %s", res.StatusCode(), res.Body)
	}
	return *res.JSON200
}

func answerEnrolment(t *testing.T, b *testkit.Browser, credential json.RawMessage, name *string) *management.EnrolPasskeyResponse {
	t.Helper()
	return do(b.EnrolPasskeyWithResponse(t.Context(), management.PasskeyCreate{Credential: credential, Name: name}))
}

// enrolWith finishes b's pending sign-in by registering a passkey on device.
func enrolWith(t *testing.T, b *testkit.Browser, device *testkit.Authenticator) {
	t.Helper()
	if res := answerEnrolment(t, b, device.Create(t, beginEnrolment(t, b)), nil); res.JSON200 == nil {
		t.Fatalf("POST /auth/sign-in/enrol = %d: %s", res.StatusCode(), res.Body)
	}
}

// wantExpired fails unless b holds no pending sign-in a passkey can confirm.
func wantExpired(t *testing.T, name string, b *testkit.Browser) {
	t.Helper()
	res := do(b.BeginSecondFactorWithResponse(t.Context(), management.PendingSignInStart{}))
	refusedWith(t, name, res.StatusCode(), res.Body, res.ApplicationproblemJSON401, "sign_in_expired", "", "")
	answer := answerSecondFactor(t, b, json.RawMessage(`{}`))
	refusedWith(t, name, answer.StatusCode(), answer.Body, answer.ApplicationproblemJSON401, "sign_in_expired", "", "")
}

// requirePasskeys makes in require a passkey of those requirement covers,
// through an instance admin of its own who holds one, and returns their
// session.
func (in smtpInstance) requirePasskeys(t *testing.T, requirement management.PasskeyRequirement) *management.ClientWithResponses {
	t.Helper()
	keeper := signedIn(t, in.srv, testkit.NewMember(t, in.pool, testkit.AsInstanceAdmin()))
	registerPasskey(t, keeper, testkit.NewSyncedAuthenticator(smtpBaseURL), "Laptop")
	settings := getSettings(t, in.admin)
	settings.PasskeyRequired = &requirement
	putSettings(t, keeper.ClientWithResponses, settings)
	return keeper.ClientWithResponses
}

func TestAPasswordIsConfirmedWithAPasskeyItsMemberHolds(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	device := testkit.NewSecurityKey(passkeyOrigin)
	owner := signedIn(t, srv, m)
	p := registerPasskey(t, owner, device, "YubiKey")
	if got := currentOf(t, mySessions(t, owner)); got.SecondFactor != nil {
		t.Errorf("second_factor of a session the password was enough for = %v, want none", *got.SecondFactor)
	}
	if res := do(owner.ListMySessionsWithResponse(t.Context())); !strings.Contains(string(res.Body), `"second_factor":null`) {
		t.Errorf("GET /me/sessions = %s, want second_factor answered as null", res.Body)
	}
	before := len(auditOf(t, srv, "auth.signed_in", m.ID.String()))
	c.Advance(time.Hour)

	b := testkit.NewBrowser(t, srv.URL)
	givePassword(t, b, m.Email, m.Password, owesSecondFactor)
	if got := len(auditOf(t, srv, "auth.signed_in", m.ID.String())); got != before {
		t.Errorf("%d auth.signed_in entries with the password alone, want %d", got, before)
	}
	options := beginSecondFactor(t, b)
	var asked struct {
		UserVerification string
		AllowCredentials []any
	}
	if err := json.Unmarshal(options, &asked); err != nil || asked.UserVerification != "required" || len(asked.AllowCredentials) != 1 {
		t.Errorf("the options = %s (%v), want a verified use of the member's passkey", options, err)
	}
	res := answerSecondFactor(t, b, device.Get(t, options))
	if res.JSON200 == nil || res.JSON200.Member == nil || res.JSON200.Member.Email != m.Email {
		t.Fatalf("POST /auth/sign-in/second-factor = %d %s, want the member signed in", res.StatusCode(), res.Body)
	}
	got := currentOf(t, mySessions(t, b))
	if got.Method != management.SessionMethodLocal || got.SecondFactor == nil || *got.SecondFactor != management.SessionSecondFactorPasskey || !got.AuthenticatedAt.Equal(c.Now()) {
		t.Errorf("the session = %+v, want one opened now by password, confirmed by passkey", got)
	}
	if held := myPasskeys(t, b); held[0].LastUsedAt == nil || !held[0].LastUsedAt.Equal(c.Now()) {
		t.Errorf("last_used_at = %v, want now", held[0].LastUsedAt)
	}
	entries := auditOf(t, srv, "auth.signed_in", m.ID.String())
	if after := entries[0].After.(map[string]any); len(entries) != before+1 || after["method"] != "local" || after["second_factor"] != "passkey" || after["passkey_id"] != p.Id.String() {
		t.Errorf("%d auth.signed_in entries, the latest after = %v, want one more, saying what confirmed the password", len(entries), after)
	}
	wantExpired(t, "a pending sign-in finished already", b)
}

func TestAPendingSignInsCookieIsTheBrowsersAlone(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(smtpBaseURL), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	registerPasskey(t, signedIn(t, srv, m), testkit.NewSyncedAuthenticator(smtpBaseURL), "Laptop")
	res := do(testkit.NewBrowser(t, srv.URL).SignInWithResponse(t.Context(), management.SignInRequest{Email: m.Email, Password: m.Password}))
	cookies := res.HTTPResponse.Cookies()
	if len(cookies) != 1 {
		t.Fatalf("POST /auth/sign-in = %d %s with cookies %v, want one", res.StatusCode(), res.Body, cookies)
	}
	testkit.RecordSecret(cookies[0].Value)
	if c := cookies[0]; c.Name != "__Host-flagnetic_pending" || !c.Secure || !c.HttpOnly || c.SameSite != http.SameSiteStrictMode ||
		c.Path != "/" || c.Domain != "" || c.MaxAge != 300 {
		t.Errorf("the cookie = %s, want a __Host- cookie of five minutes no script and no other site reads", c)
	}
}

// givenPasswords are the ways a member gives their password: each prepares a
// member who holds a passkey on device, or none when it is nil, and returns
// what gives the password through a browser.
var givenPasswords = map[string]func(t *testing.T, in smtpInstance, admin *testkit.Browser, device *testkit.Authenticator,
) func(b *testkit.Browser) (status int, body []byte, p *management.Problem){
	"sign-in": func(t *testing.T, in smtpInstance, _ *testkit.Browser, device *testkit.Authenticator) func(*testkit.Browser) (int, []byte, *management.Problem) {
		m := testkit.NewMember(t, in.pool)
		if device != nil {
			registerPasskey(t, signedIn(t, in.srv, m), device, "Laptop")
		}
		return func(b *testkit.Browser) (int, []byte, *management.Problem) {
			res := do(b.SignInWithResponse(t.Context(), management.SignInRequest{Email: m.Email, Password: m.Password}))
			return res.StatusCode(), res.Body, res.ApplicationproblemJSON401
		}
	},
	"password reset": func(t *testing.T, in smtpInstance, admin *testkit.Browser, device *testkit.Authenticator) func(*testkit.Browser) (int, []byte, *management.Problem) {
		m := testkit.NewMember(t, in.pool)
		if device != nil {
			registerPasskey(t, signedIn(t, in.srv, m), device, "Laptop")
		}
		link := issueReset(t, admin.ClientWithResponses, m.ID).Url
		return func(b *testkit.Browser) (int, []byte, *management.Problem) {
			res := completeReset(t, b, link, newPassword)
			wantResetGone(t, in.srv, link, "a completed reset")
			return res.StatusCode(), res.Body, res.ApplicationproblemJSON401
		}
	},
	"invitation": func(t *testing.T, in smtpInstance, admin *testkit.Browser, device *testkit.Authenticator) func(*testkit.Browser) (int, []byte, *management.Problem) {
		link := ""
		if device == nil {
			link = *invite(t, admin.ClientWithResponses, "Ada").Invitation.Url
		} else {
			link = invitedAgain(t, in, admin, device)
		}
		return func(b *testkit.Browser) (int, []byte, *management.Problem) {
			res := accept(t, b, link, newPassword)
			wantGone(t, in.srv, link, "an accepted invitation")
			return res.StatusCode(), res.Body, res.ApplicationproblemJSON401
		}
	},
}

// invitedAgain returns the invitation link of a member who holds a passkey on
// device from before they were deactivated: passkeys signed nobody in when
// they came back, so they were invited again.
func invitedAgain(t *testing.T, in smtpInstance, admin *testkit.Browser, device *testkit.Authenticator) string {
	t.Helper()
	m := testkit.NewMember(t, in.pool)
	registerPasskey(t, signedIn(t, in.srv, m), device, "Laptop")
	in.clearPassword(t, m)
	if res := do(admin.DeactivateMemberWithResponse(t.Context(), m.ID.String())); res.JSON200 == nil {
		t.Fatalf("deactivating = %d %s", res.StatusCode(), res.Body)
	}
	settings := getSettings(t, in.admin)
	settings.PasskeySignInEnabled = new(false)
	putSettings(t, admin.ClientWithResponses, settings)
	back := do(admin.ReactivateMemberWithResponse(t.Context(), m.ID.String()))
	if back.JSON200 == nil {
		t.Fatalf("reactivating = %d %s", back.StatusCode(), back.Body)
	}
	recordLink(t, back.JSON200)
	settings.PasskeySignInEnabled = new(true)
	putSettings(t, admin.ClientWithResponses, settings)
	return *back.JSON200.Invitation.Url
}

func TestAPasswordIsNeverEnoughWhereAPasskeyIsHeldOrRequired(t *testing.T) {
	recordedSources := map[string]string{"sign-in": "sign_in", "password reset": "reset", "invitation": "invitation"}
	for source, prepare := range givenPasswords {
		t.Run(source, func(t *testing.T) {
			in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
			// wantRecorded fails unless n pending sign-ins are recorded, the
			// latest for purpose.
			wantRecorded := func(n int, purpose string) {
				t.Helper()
				entries := smtpAudit(t, in.admin, "auth.sign_in_pending")
				if len(entries) != n {
					t.Fatalf("%d auth.sign_in_pending entries, want %d", len(entries), n)
				}
				if after := entries[0].After.(map[string]any); after["method"] != "local" || after["purpose"] != purpose || after["source"] != recordedSources[source] {
					t.Errorf("auth.sign_in_pending after = %v, want the purpose %s and the source %s", after, purpose, recordedSources[source])
				}
			}
			admin := signedIn(t, in.srv, in.member)
			device := testkit.NewSyncedAuthenticator(smtpBaseURL)
			held, neither := prepare(t, in, admin, device), prepare(t, in, admin, nil)
			uncovered, required := prepare(t, in, admin, nil), prepare(t, in, admin, nil)
			heldDevice := testkit.NewSyncedAuthenticator(smtpBaseURL)
			heldAndRequired := prepare(t, in, admin, heldDevice)

			b := testkit.NewBrowser(t, in.srv.URL)
			if status, body, _ := neither(b); status != http.StatusOK || pendingOf(b) != "" {
				t.Errorf("with no passkey held or required = %d %s, want 200 and nothing pending", status, body)
			}
			b = testkit.NewBrowser(t, in.srv.URL)
			status, body, p := held(b)
			wantOwed(t, b, status, body, p, owesSecondFactor)
			wantRecorded(1, "second_factor")
			confirmWith(t, b, device)
			wantSignedIn(t, b, "confirmed")

			keeper := in.requirePasskeys(t, management.PasskeyRequirementInstanceAdmins)
			if status, body, _ = uncovered(testkit.NewBrowser(t, in.srv.URL)); status != http.StatusOK {
				t.Errorf("with a passkey required of instance admins = %d %s, want 200 for another member", status, body)
			}
			settings := getSettings(t, in.admin)
			settings.PasskeyRequired = new(management.PasskeyRequirementEveryone)
			putSettings(t, keeper, settings)
			b = testkit.NewBrowser(t, in.srv.URL)
			status, body, p = required(b)
			wantOwed(t, b, status, body, p, owesEnrolment)
			wantRecorded(2, "enrol")
			enrolWith(t, b, testkit.NewSyncedAuthenticator(smtpBaseURL))
			if got := currentOf(t, mySessions(t, b)); got.Method != management.SessionMethodLocal || got.SecondFactor == nil {
				t.Errorf("the session = %+v, want one by password, confirmed by passkey", got)
			}
			b = testkit.NewBrowser(t, in.srv.URL)
			status, body, p = heldAndRequired(b)
			wantOwed(t, b, status, body, p, owesSecondFactor)
			confirmWith(t, b, heldDevice)
		})
	}
}

func TestAnInstanceAdminRegistersThePasskeyRequiredOfThem(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	open := signedIn(t, in.srv, in.member)
	in.requirePasskeys(t, management.PasskeyRequirementInstanceAdmins)
	wantSignedIn(t, open, "a session open when the requirement came")

	b := testkit.NewBrowser(t, in.srv.URL)
	givePassword(t, b, in.member.Email, in.member.Password, owesEnrolment)
	wantExpired(t, "confirming with a passkey where one is to be registered", b)
	device := testkit.NewSyncedAuthenticator(smtpBaseURL)

	blank := answerEnrolment(t, b, device.Create(t, beginEnrolment(t, b)), new(" "))
	if blank.ApplicationproblemJSON422 == nil {
		t.Errorf("a blank name = %d %s, want 422", blank.StatusCode(), blank.Body)
	}
	for range access.MaxPendingSignInFailures + 1 {
		res := answerEnrolment(t, b, json.RawMessage(`{}`), nil)
		refusedWith(t, "no credential", res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "invalid_passkey", "/credential", "invalid_passkey")
	}
	if res := answerEnrolment(t, b, device.Create(t, beginEnrolment(t, b)), new("Work laptop")); res.JSON200 == nil {
		t.Fatalf("POST /auth/sign-in/enrol = %d %s, want the member signed in", res.StatusCode(), res.Body)
	}
	if got := passkeyNames(myPasskeys(t, b)); !slices.Equal(got, []string{"Work laptop"}) {
		t.Errorf("passkeys = %q, want the one registered", got)
	}
	if entries := smtpAudit(t, in.admin, "passkey.registered"); entries[0].Entity.Key != "Work laptop" {
		t.Errorf("the latest passkey.registered = %+v, want the one registered", entries[0])
	}
	again := do(b.BeginPasskeyEnrolmentWithResponse(t.Context(), management.PendingSignInStart{}))
	refusedWith(t, "a sign-in finished already", again.StatusCode(), again.Body, again.ApplicationproblemJSON401, "sign_in_expired", "", "")
	confirmedIn(t, in.srv, in.member, device)
}

func TestEnrolmentAddsNoPasskeyBesideOneTheMemberHolds(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	m := testkit.NewMember(t, in.pool)
	owner := signedIn(t, in.srv, m)
	in.requirePasskeys(t, management.PasskeyRequirementEveryone)
	stranger := testkit.NewBrowser(t, in.srv.URL)
	givePassword(t, stranger, m.Email, m.Password, owesEnrolment)
	created := testkit.NewSyncedAuthenticator(smtpBaseURL).Create(t, beginEnrolment(t, stranger))
	registerPasskey(t, owner, testkit.NewSyncedAuthenticator(smtpBaseURL), "Laptop")

	res := answerEnrolment(t, stranger, created, nil)
	refusedWith(t, "enrolling after the member did", res.StatusCode(), res.Body, res.ApplicationproblemJSON401, "sign_in_expired", "", "")
	begin := do(stranger.BeginPasskeyEnrolmentWithResponse(t.Context(), management.PendingSignInStart{}))
	refusedWith(t, "the options after the member did", begin.StatusCode(), begin.Body, begin.ApplicationproblemJSON401, "sign_in_expired", "", "")
	if got := passkeyNames(myPasskeys(t, owner)); !slices.Equal(got, []string{"Laptop"}) {
		t.Errorf("passkeys = %q, want the member's own alone", got)
	}
	givePassword(t, stranger, m.Email, m.Password, owesSecondFactor)
}

func TestAMemberIsMailedOfThePasskeyRegisteredAtSignIn(t *testing.T) {
	t.Parallel()
	in := startMailingInstance(t, testkit.MailpitOpen, []testkit.ServerOption{withPasskeys(), testkit.WithDefaultLocale("en")})
	in.requirePasskeys(t, management.PasskeyRequirementEveryone)
	m := testkit.NewMember(t, in.pool)
	b := testkit.NewBrowser(t, in.srv.URL)
	givePassword(t, b, m.Email, m.Password, owesEnrolment)
	enrolWith(t, b, testkit.NewSyncedAuthenticator(smtpBaseURL))
	if got := in.mp.AwaitMails(t, m.Email, 1)[0].Subject; got != "A passkey of yours was added to Flagnetic" {
		t.Errorf("mailed %q, want the passkey added", got)
	}
}

func TestAWrongPasskeyDoesNotConfirmAPassword(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	registerPasskey(t, signedIn(t, srv, m), device, "Laptop")
	theirs := testkit.NewSyncedAuthenticator(passkeyOrigin)
	registerPasskey(t, signedIn(t, srv, testkit.NewMember(t, testkit.Pool(t))), theirs, "Laptop")
	pending := func(t *testing.T) *testkit.Browser {
		t.Helper()
		b := testkit.NewBrowser(t, srv.URL)
		givePassword(t, b, m.Email, m.Password, owesSecondFactor)
		return b
	}
	// wantWrong fails unless res refused the passkey, recorded, and left b's
	// pending sign-in to be confirmed with the right one.
	wantWrong := func(t *testing.T, b *testkit.Browser, res *management.ConfirmSecondFactorResponse) {
		t.Helper()
		refusedWith(t, "the answer", res.StatusCode(), res.Body, res.ApplicationproblemJSON401, "invalid_credentials", "", "")
		entries := auditOf(t, srv, "auth.sign_in_failed", m.ID.String())
		if len(entries) == 0 {
			t.Fatal("no auth.sign_in_failed is recorded")
		}
		if after := entries[0].After.(map[string]any); after["reason"] != "wrong_passkey" || after["method"] != "local" || after["second_factor"] != "passkey" {
			t.Errorf("auth.sign_in_failed after = %v, want the wrong passkey beside the password", after)
		}
		confirmWith(t, b, device)
	}

	for name, spoil := range map[string]func(*testkit.Authenticator){
		"another origin":     func(a *testkit.Authenticator) { a.Origin = "http://localhost.example:8080" },
		"another party":      func(a *testkit.Authenticator) { a.RPID = "example.com" },
		"an unverified user": func(a *testkit.Authenticator) { a.UserVerified = false },
	} {
		t.Run(name, func(t *testing.T) {
			b, spoiled := pending(t), *device
			spoil(&spoiled)
			wantWrong(t, b, answerSecondFactor(t, b, spoiled.Get(t, beginSecondFactor(t, b))))
		})
	}
	t.Run("a passkey of another member", func(t *testing.T) {
		b := pending(t)
		wantWrong(t, b, answerSecondFactor(t, b, theirs.GetUnasked(t, beginSecondFactor(t, b))))
	})
	t.Run("an answer to another ceremony", func(t *testing.T) {
		b := pending(t)
		wantWrong(t, b, answerSecondFactor(t, b, device.Get(t, beginPasskeySignIn(t, b))))
	})
	t.Run("no ceremony at all", func(t *testing.T) {
		b := pending(t)
		wantWrong(t, b, answerSecondFactor(t, b, json.RawMessage(`{}`)))
	})
}

func TestACopyOfADeviceBoundPasskeyConfirmsNoPassword(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	device := testkit.NewSecurityKey(passkeyOrigin)
	registerPasskey(t, signedIn(t, srv, m), device, "YubiKey")
	copied := *device
	confirmedIn(t, srv, m, device)
	confirmedIn(t, srv, m, device)

	b := testkit.NewBrowser(t, srv.URL)
	givePassword(t, b, m.Email, m.Password, owesSecondFactor)
	res := answerSecondFactor(t, b, copied.Get(t, beginSecondFactor(t, b)))
	refusedWith(t, "the copy, behind the original", res.StatusCode(), res.Body, res.ApplicationproblemJSON401, "invalid_credentials", "", "")
	if entries := auditOf(t, srv, "auth.sign_in_failed", m.ID.String()); len(entries) != 1 || entries[0].After.(map[string]any)["reason"] != "passkey_copied" {
		t.Errorf("auth.sign_in_failed entries = %+v, want one for the copy", entries)
	}
	confirmWith(t, b, device)
}

func TestFiveWrongPasskeysEndAPendingSignIn(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	registerPasskey(t, signedIn(t, srv, m), device, "Laptop")
	b, other := testkit.NewBrowser(t, srv.URL), testkit.NewBrowser(t, srv.URL)
	givePassword(t, b, m.Email, m.Password, owesSecondFactor)
	givePassword(t, other, m.Email, m.Password, owesSecondFactor)
	answer := device.Get(t, beginSecondFactor(t, b))
	for range 5 {
		// The ceremony is kept for the right answer: none of these is one.
		ceremony := b.Cookie(management.CeremonyCookie)
		b.SetCookie(management.CeremonyCookie, "")
		res := answerSecondFactor(t, b, json.RawMessage(`{}`))
		refusedWith(t, "a wrong answer", res.StatusCode(), res.Body, res.ApplicationproblemJSON401, "invalid_credentials", "", "")
		b.SetCookie(management.CeremonyCookie, ceremony)
	}
	res := answerSecondFactor(t, b, answer)
	refusedWith(t, "the right answer after five wrong ones", res.StatusCode(), res.Body, res.ApplicationproblemJSON401, "sign_in_expired", "", "")
	wantExpired(t, "after five wrong answers", b)
	confirmWith(t, other, device)
	// The email is not locked: the password was right each time.
	confirmedIn(t, srv, m, device)
}

func TestWrongSecondFactorsThrottleTheAddress(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), trustLoopback(), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	registerPasskey(t, signedIn(t, srv, m), device, "Laptop")
	b := fromAddress(t, srv, someAddress())
	givePassword(t, b, m.Email, m.Password, owesSecondFactor)
	// Wrong passkeys alone bring the address to one short of the throttle.
	for range access.SourceFailureLimit - 1 {
		answerPasskeySignIn(t, b, json.RawMessage(`{}`))
	}
	wrong := answerSecondFactor(t, b, json.RawMessage(`{}`))
	refusedWith(t, "the last before the throttle", wrong.StatusCode(), wrong.Body, wrong.ApplicationproblemJSON401, "invalid_credentials", "", "")
	res := answerSecondFactor(t, b, device.Get(t, beginSecondFactor(t, b)))
	refusedWith(t, "past the throttle", res.StatusCode(), res.Body, res.ApplicationproblemJSON429, "rate_limited", "", "")
	b.Header.Set("X-Forwarded-For", someAddress())
	confirmWith(t, b, device)
}

func TestAPendingSignInIsFinishedInItsOwnBrowserInTime(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	registerPasskey(t, signedIn(t, srv, m), device, "Laptop")
	b := testkit.NewBrowser(t, srv.URL)
	givePassword(t, b, m.Email, m.Password, owesSecondFactor)
	answer := device.Get(t, beginSecondFactor(t, b))

	other := testkit.NewBrowser(t, srv.URL)
	wantExpired(t, "a browser that gave no password", other)
	other.SetCookie(management.PendingCookie, "forged")
	wantExpired(t, "a forged cookie", other)
	other.SetCookie(management.CeremonyCookie, b.Cookie(management.CeremonyCookie))
	stolen := answerSecondFactor(t, other, answer)
	refusedWith(t, "the answer from another browser", stolen.StatusCode(), stolen.Body, stolen.ApplicationproblemJSON401, "sign_in_expired", "", "")
	if res := answerSecondFactor(t, b, answer); res.JSON200 == nil {
		t.Errorf("the browser's own answer = %d %s, want 200: the other changed nothing", res.StatusCode(), res.Body)
	}

	late := testkit.NewBrowser(t, srv.URL)
	givePassword(t, late, m.Email, m.Password, owesSecondFactor)
	c.Advance(access.PendingSignInLifetime)
	wantExpired(t, "after five minutes", late)
}

func TestAPendingSignInEndsWithWhatItProved(t *testing.T) {
	for name, change := range map[string]func(t *testing.T, in smtpInstance, admin *testkit.Browser, owner *testkit.Browser, m testkit.Member){
		"the password changed": func(t *testing.T, _ smtpInstance, _, owner *testkit.Browser, m testkit.Member) {
			testkit.RecordSecret(newPassword)
			res := do(owner.ChangeMyPasswordWithResponse(t.Context(), management.PasswordChange{CurrentPassword: m.Password, NewPassword: newPassword}))
			if res.StatusCode() != http.StatusNoContent {
				t.Fatalf("changing the password = %d %s", res.StatusCode(), res.Body)
			}
		},
		"the member was deactivated": func(t *testing.T, _ smtpInstance, admin, _ *testkit.Browser, m testkit.Member) {
			if res := do(admin.DeactivateMemberWithResponse(t.Context(), m.ID.String())); res.JSON200 == nil {
				t.Fatalf("deactivating = %d %s", res.StatusCode(), res.Body)
			}
		},
		"the passkeys were removed": func(t *testing.T, _ smtpInstance, admin, _ *testkit.Browser, m testkit.Member) {
			if res := do(admin.RemoveMemberPasskeysWithResponse(t.Context(), m.ID.String())); res.StatusCode() != http.StatusNoContent {
				t.Fatalf("removing the passkeys = %d %s", res.StatusCode(), res.Body)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
			admin, m := signedIn(t, in.srv, in.member), testkit.NewMember(t, in.pool)
			owner := signedIn(t, in.srv, m)
			device := testkit.NewSyncedAuthenticator(smtpBaseURL)
			registerPasskey(t, owner, device, "Laptop")
			b := testkit.NewBrowser(t, in.srv.URL)
			givePassword(t, b, m.Email, m.Password, owesSecondFactor)
			answer := device.Get(t, beginSecondFactor(t, b))
			change(t, in, admin, owner, m)
			res := answerSecondFactor(t, b, answer)
			refusedWith(t, name, res.StatusCode(), res.Body, res.ApplicationproblemJSON401, "sign_in_expired", "", "")
			// Nor is anybody asked for a passkey, or told which the member holds.
			wantExpired(t, name, b)
			if entries := smtpAudit(t, in.admin, "auth.sign_in_failed"); len(entries) != 0 {
				t.Errorf("%d auth.sign_in_failed entries, want none: no passkey was wrong", len(entries))
			}
		})
	}
}

func TestAPendingSignInIsRefusedAsItsPasswordIs(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	m := testkit.NewMember(t, in.pool, testkit.WithEmail("ann@corp.example"))
	device := testkit.NewSyncedAuthenticator(smtpBaseURL)
	registerPasskey(t, signedIn(t, in.srv, m), device, "Laptop")
	b := testkit.NewBrowser(t, in.srv.URL)
	givePassword(t, b, m.Email, m.Password, owesSecondFactor)
	answer := device.Get(t, beginSecondFactor(t, b))
	in.enforce(t, "corp.example")
	begin := do(b.BeginSecondFactorWithResponse(t.Context(), management.PendingSignInStart{}))
	refusedWith(t, "the options", begin.StatusCode(), begin.Body, begin.ApplicationproblemJSON403, "sso_required", "", "")
	res := answerSecondFactor(t, b, answer)
	refusedWith(t, "the answer", res.StatusCode(), res.Body, res.ApplicationproblemJSON403, "sso_required", "", "")
}

func TestAPasswordResetDoesNotStandInForThePasskey(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	admin := testkit.InstanceAdminSession(t, srv)
	m := testkit.NewMember(t, testkit.Pool(t))
	owner := signedIn(t, srv, m)
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	registerPasskey(t, owner, device, "Laptop")
	link := issueReset(t, admin, m.ID).Url
	b := testkit.NewBrowser(t, srv.URL)
	res := completeReset(t, b, link, newPassword)
	wantOwed(t, b, res.StatusCode(), res.Body, res.ApplicationproblemJSON401, owesSecondFactor)
	wantResetGone(t, srv, link, "a reset whose passkey is still owed")
	wantSignedOut(t, owner, "a session from before the reset")
	if entries := auditOf(t, srv, "password.reset", m.ID.String()); len(entries) != 1 {
		t.Errorf("%d password.reset entries, want one", len(entries))
	}
	enrol := do(b.BeginPasskeyEnrolmentWithResponse(t.Context(), management.PendingSignInStart{}))
	refusedWith(t, "registering another passkey instead", enrol.StatusCode(), enrol.Body, enrol.ApplicationproblemJSON401, "sign_in_expired", "", "")
	givePassword(t, testkit.NewBrowser(t, srv.URL), m.Email, newPassword, owesSecondFactor)
	confirmWith(t, b, device)
	wantSignedIn(t, b, "confirmed")
}

func TestRemovingAMembersPasskeysLetsThemRegisterAnother(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	m := testkit.NewMember(t, in.pool)
	registerPasskey(t, signedIn(t, in.srv, m), testkit.NewSyncedAuthenticator(smtpBaseURL), "Lost phone")
	in.requirePasskeys(t, management.PasskeyRequirementEveryone)
	b := testkit.NewBrowser(t, in.srv.URL)
	givePassword(t, b, m.Email, m.Password, owesSecondFactor)
	if res := do(in.admin.RemoveMemberPasskeysWithResponse(t.Context(), m.ID.String())); res.StatusCode() != http.StatusNoContent {
		t.Fatalf("DELETE /members/{member}/passkeys = %d: %s", res.StatusCode(), res.Body)
	}
	begin := do(b.BeginSecondFactorWithResponse(t.Context(), management.PendingSignInStart{}))
	refusedWith(t, "confirming with a passkey removed since", begin.StatusCode(), begin.Body, begin.ApplicationproblemJSON401, "sign_in_expired", "", "")
	givePassword(t, b, m.Email, m.Password, owesEnrolment)
	enrolWith(t, b, testkit.NewSyncedAuthenticator(smtpBaseURL))
	wantSignedIn(t, b, "enrolled again")
}

func TestAPasskeyAloneIsNeverAskedForASecondFactor(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	m := testkit.NewMember(t, in.pool)
	device := testkit.NewSyncedAuthenticator(smtpBaseURL)
	registerPasskey(t, signedIn(t, in.srv, m), device, "Laptop")
	link := *invite(t, in.session(t), "Ada").Invitation.Url
	in.requirePasskeys(t, management.PasskeyRequirementEveryone)

	b := testkit.NewBrowser(t, in.srv.URL)
	if res := answerPasskeySignIn(t, b, device.Get(t, beginPasskeySignIn(t, b))); res.JSON200 == nil {
		t.Fatalf("the passkey alone = %d %s, want 200", res.StatusCode(), res.Body)
	}
	if got := currentOf(t, mySessions(t, b)); got.Method != management.SessionMethodPasskey || got.SecondFactor != nil {
		t.Errorf("the session = %+v, want one by passkey with no second factor", got)
	}
	b = testkit.NewBrowser(t, in.srv.URL)
	begun := do(b.BeginInvitationPasskeyWithResponse(t.Context(), secretOf(link), management.InvitationPasskeyStart{}))
	if begun.JSON200 == nil {
		t.Fatalf("options to accept = %d %s", begun.StatusCode(), begun.Body)
	}
	if res := acceptWithPasskey(t, b, link, testkit.NewSyncedAuthenticator(smtpBaseURL).Create(t, *begun.JSON200), nil); res.JSON200 == nil {
		t.Errorf("accepting with a passkey = %d %s, want 200", res.StatusCode(), res.Body)
	}
}

func TestWhoeverRequiresPasskeysHoldsOne(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	b := signedIn(t, in.srv, in.member)
	put := func(change func(*management.AuthSettings)) *management.UpdateAuthSettingsResponse {
		t.Helper()
		settings := getSettings(t, in.admin)
		change(&settings)
		return do(b.UpdateAuthSettingsWithResponse(t.Context(), settings))
	}
	require := func(r management.PasskeyRequirement) func(*management.AuthSettings) {
		return func(s *management.AuthSettings) { s.PasskeyRequired = &r }
	}
	for _, r := range []management.PasskeyRequirement{management.PasskeyRequirementInstanceAdmins, management.PasskeyRequirementEveryone} {
		res := put(require(r))
		refusedWith(t, string(r), res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "passkey_required_for_caller", "", "")
	}
	unknown := put(require("somebody"))
	refusedWith(t, "an unknown requirement", unknown.StatusCode(), unknown.Body, unknown.ApplicationproblemJSON422, "invalid_auth_settings", "/passkey_required", "unknown_requirement")

	// Somebody else requires it; the settings stay editable by one who holds none.
	in.requirePasskeys(t, management.PasskeyRequirementEveryone)
	if res := put(func(s *management.AuthSettings) { s.PasswordMinLength = 14 }); res.JSON200 == nil {
		t.Errorf("another change = %d %s, want 200", res.StatusCode(), res.Body)
	}
	if res := put(func(s *management.AuthSettings) { s.PasskeyRequired, s.PasswordMinLength = nil, 15 }); res.JSON200 == nil ||
		*res.JSON200.PasskeyRequired != management.PasskeyRequirementEveryone || res.JSON200.PasswordMinLength != 15 {
		t.Errorf("a change that leaves it out = %d %s, want the requirement kept", res.StatusCode(), res.Body)
	}
	if res := put(require(management.PasskeyRequirementOff)); res.JSON200 == nil || *res.JSON200.PasskeyRequired != management.PasskeyRequirementOff {
		t.Errorf("turning it off = %d %s, want 200", res.StatusCode(), res.Body)
	}
	entry := smtpAudit(t, in.admin, "auth_settings.updated")[0]
	if before, after := entry.Before.(map[string]any)["passkey_required"], entry.After.(map[string]any)["passkey_required"]; before != "everyone" || after != "off" {
		t.Errorf("audited %v then %v, want everyone then off", before, after)
	}
}

func TestPasskeysAreRequiredOnlyWhereTheyCanBeBoundToAnAddress(t *testing.T) {
	for name, opts := range map[string][]testkit.ServerOption{
		"no base URL":             nil,
		"a base URL without name": {testkit.WithBaseURL("http://127.0.0.1:8080")},
	} {
		t.Run(name, func(t *testing.T) {
			pool := testkit.FreshPool(t)
			srv := testkit.StartServer(t, append(opts, testkit.WithPool(pool), withPasskeys())...)
			admin := testkit.InstanceAdminSessionOn(t, srv, pool)
			settings := getSettings(t, admin)
			settings.PasskeyRequired = new(management.PasskeyRequirementEveryone)
			res := do(admin.UpdateAuthSettingsWithResponse(t.Context(), settings))
			refusedWith(t, name, res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "base_url_required", "", "")
		})
	}
}

func TestAPendingSignInWaitsForAnAddressPasskeysAreBoundTo(t *testing.T) {
	m := testkit.NewMember(t, testkit.Pool(t))
	registerPasskey(t, signedIn(t, testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys()), m), testkit.NewSyncedAuthenticator(passkeyOrigin), "Laptop")

	// The same instance, started again without its base URL: the passkey is
	// still owed, though nothing can verify it.
	b := testkit.NewBrowser(t, testkit.StartServer(t, withPasskeys()).URL)
	givePassword(t, b, m.Email, m.Password, owesSecondFactor)
	check := func(operation string, status int, body []byte, p *management.Problem) {
		t.Helper()
		refusedWith(t, operation, status, body, p, "passkeys_unavailable", "", "")
	}
	begin := do(b.BeginSecondFactorWithResponse(t.Context(), management.PendingSignInStart{}))
	check("options to confirm", begin.StatusCode(), begin.Body, begin.ApplicationproblemJSON409)
	confirm := answerSecondFactor(t, b, json.RawMessage(`{}`))
	check("confirming", confirm.StatusCode(), confirm.Body, confirm.ApplicationproblemJSON409)
	enrolBegin := do(b.BeginPasskeyEnrolmentWithResponse(t.Context(), management.PendingSignInStart{}))
	check("options to enrol", enrolBegin.StatusCode(), enrolBegin.Body, enrolBegin.ApplicationproblemJSON409)
	enrol := answerEnrolment(t, b, json.RawMessage(`{}`), nil)
	check("enrolling", enrol.StatusCode(), enrol.Body, enrol.ApplicationproblemJSON409)
}

func TestTheRetentionWorkerPurgesPendingSignInsNobodyFinished(t *testing.T) {
	c := testkit.Clock()
	pool := testkit.FreshPool(t)
	srv := testkit.StartServer(t, testkit.WithPool(pool), testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, pool)
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	registerPasskey(t, signedIn(t, srv, m), device, "Laptop")
	abandoned, begun := testkit.NewBrowser(t, srv.URL), testkit.NewBrowser(t, srv.URL)
	givePassword(t, abandoned, m.Email, m.Password, owesSecondFactor)
	c.Advance(4 * time.Minute)
	givePassword(t, begun, m.Email, m.Password, owesSecondFactor)
	c.Advance(time.Minute)

	purge(t, srv)
	if n := purged(t, srv, "pending_sign_ins"); n != 1 {
		t.Errorf("purged pending sign-ins = %d, want the one that expired", n)
	}
	confirmWith(t, begun, device)
}
