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
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// passkeyOrigin is the public address of the instances of these tests:
// browsers let a page on localhost use passkeys without TLS.
const passkeyOrigin = "http://localhost:8080"

// withPasskeys serves an instance that switched passkeys on.
func withPasskeys() testkit.ServerOption {
	return testkit.WithExperimentalFeatures(access.FeaturePasskeys)
}

// beginRegistration returns the creation options b is answered with.
func beginRegistration(t *testing.T, b *testkit.Browser) json.RawMessage {
	t.Helper()
	res := do(b.BeginMyPasskeyRegistrationWithResponse(t.Context()))
	if res.JSON200 == nil {
		t.Fatalf("POST /me/passkeys/options = %d: %s", res.StatusCode(), res.Body)
	}
	return *res.JSON200
}

// registerPasskey registers a passkey of b's member on device, named name.
func registerPasskey(t *testing.T, b *testkit.Browser, device *testkit.Authenticator, name string) management.Passkey {
	t.Helper()
	res := finishRegistration(t, b, device.Create(t, beginRegistration(t, b)), &name)
	if res.JSON201 == nil {
		t.Fatalf("POST /me/passkeys = %d: %s", res.StatusCode(), res.Body)
	}
	return *res.JSON201
}

func finishRegistration(t *testing.T, b *testkit.Browser, credential json.RawMessage, name *string) *management.RegisterMyPasskeyResponse {
	t.Helper()
	return do(b.RegisterMyPasskeyWithResponse(t.Context(), management.PasskeyCreate{Credential: credential, Name: name}))
}

func myPasskeys(t *testing.T, c management.ClientWithResponsesInterface) []management.Passkey {
	t.Helper()
	res := do(c.ListMyPasskeysWithResponse(t.Context()))
	if res.JSON200 == nil {
		t.Fatalf("GET /me/passkeys = %d: %s", res.StatusCode(), res.Body)
	}
	return res.JSON200.Items
}

// clearPassword leaves m without a password, as one who removed it while an
// auth provider that is gone since signed them in.
func clearPassword(t *testing.T, m testkit.Member) {
	t.Helper()
	smtpInstance{pool: testkit.Pool(t)}.clearPassword(t, m)
}

// clearPassword is clearPassword for a member of the instance in.
func (in smtpInstance) clearPassword(t *testing.T, m testkit.Member) {
	t.Helper()
	if err := pgaccess.NewStore(in.pool).ClearPasswordHash(t.Context(), m.ID, time.Now()); err != nil {
		t.Fatal(err)
	}
}

func passkeyNames(passkeys []management.Passkey) []string {
	names := make([]string, len(passkeys))
	for i, p := range passkeys {
		names[i] = p.Name
	}
	return names
}

func TestAMemberRegistersPasskeysAndSeesThem(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t), testkit.WithDisplayName("Ada Lovelace"))
	b := signedIn(t, srv, m)
	b.Header.Set("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15")
	if got := myPasskeys(t, b); len(got) != 0 {
		t.Fatalf("passkeys before any = %+v", got)
	}

	options := beginRegistration(t, b)
	var asked struct {
		RP   struct{ ID, Name string }
		User struct{ ID, Name, DisplayName string }

		Attestation            string
		AuthenticatorSelection struct{ ResidentKey, UserVerification, AuthenticatorAttachment string }
		ExcludeCredentials     []struct{ ID string }
	}
	if err := json.Unmarshal(options, &asked); err != nil {
		t.Fatal(err)
	}
	if asked.RP.ID != "localhost" || asked.User.Name != m.Email || asked.User.DisplayName != "Ada Lovelace" ||
		asked.Attestation != "none" || asked.AuthenticatorSelection.ResidentKey != "required" ||
		asked.AuthenticatorSelection.UserVerification != "required" || asked.AuthenticatorSelection.AuthenticatorAttachment != "" {
		t.Errorf("the options = %s, want a verified resident key on any authenticator, for the member at localhost", options)
	}

	synced := testkit.NewSyncedAuthenticator(passkeyOrigin)
	res := finishRegistration(t, b, synced.Create(t, options), nil)
	if res.JSON201 == nil {
		t.Fatalf("POST /me/passkeys = %d: %s", res.StatusCode(), res.Body)
	}
	first := *res.JSON201
	if first.Name != "Passkey (macOS)" || !first.BackedUp || first.DeviceBound || first.LastUsedAt != nil || !first.CreatedAt.Equal(c.Now()) {
		t.Errorf("the passkey = %+v, want a synced one named after the platform, never used", first)
	}
	c.Advance(time.Minute)
	second := registerPasskey(t, b, testkit.NewSecurityKey(passkeyOrigin), " YubiKey ")
	if second.Name != "YubiKey" || second.BackedUp || !second.DeviceBound {
		t.Errorf("the security key's passkey = %+v, want one bound to the device, its name trimmed", second)
	}
	if got := passkeyNames(myPasskeys(t, b)); !slices.Equal(got, []string{"Passkey (macOS)", "YubiKey"}) {
		t.Errorf("the passkeys = %v, want the two, the oldest first", got)
	}
	if err := json.Unmarshal(beginRegistration(t, b), &asked); err != nil || len(asked.ExcludeCredentials) != 2 {
		t.Errorf("the next options exclude %d credentials (%v), want the two held", len(asked.ExcludeCredentials), err)
	}

	// A script may read them with a token, and change nothing.
	token := testkit.PersonalToken(t, testkit.Pool(t), m.ID, "script", access.AllScopes()...)
	script := testkit.Client(t, srv, token)
	if got := myPasskeys(t, script); len(got) != 2 {
		t.Errorf("the member's token reads %d passkeys, want 2", len(got))
	}
	begin := do(script.BeginMyPasskeyRegistrationWithResponse(t.Context()))
	refusedWith(t, "a token beginning a registration", begin.StatusCode(), begin.Body, begin.ApplicationproblemJSON403, "session_required", "", "")
	rename := do(script.RenameMyPasskeyWithResponse(t.Context(), first.Id.String(), management.PasskeyUpdate{Name: "x"}))
	refusedWith(t, "a token renaming", rename.StatusCode(), rename.Body, rename.ApplicationproblemJSON403, "session_required", "", "")

	entries := auditOf(t, srv, "passkey.registered", first.Id.String())
	if len(entries) != 1 || entries[0].Actor.MemberId == nil || entries[0].Actor.MemberId.String() != m.ID.String() {
		t.Fatalf("passkey.registered entries = %+v, want one by the member", entries)
	}
	if after := entries[0].After.(map[string]any); after["name"] != first.Name || after["member_email"] != m.Email || after["device_bound"] != false {
		t.Errorf("entry after = %v, want the passkey's name, kind and member", after)
	}
}

func TestPasskeysChangeOnlyInASessionThatProvedItsMemberRecently(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	b := signedIn(t, srv, testkit.NewMember(t, testkit.Pool(t)))
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	p := registerPasskey(t, b, device, "Laptop")
	c.Advance(8 * time.Minute)
	created := device.Create(t, beginRegistration(t, b))
	c.Advance(3 * time.Minute)

	begin := do(b.BeginMyPasskeyRegistrationWithResponse(t.Context()))
	refusedWith(t, "options", begin.StatusCode(), begin.Body, begin.ApplicationproblemJSON403, "reauthentication_required", "", "")
	finish := finishRegistration(t, b, created, nil)
	refusedWith(t, "registering", finish.StatusCode(), finish.Body, finish.ApplicationproblemJSON403, "reauthentication_required", "", "")
	remove := do(b.RemoveMyPasskeyWithResponse(t.Context(), p.Id.String()))
	refusedWith(t, "removing", remove.StatusCode(), remove.Body, remove.ApplicationproblemJSON403, "reauthentication_required", "", "")
	if res := do(b.RenameMyPasskeyWithResponse(t.Context(), p.Id.String(), management.PasskeyUpdate{Name: "Old laptop"})); res.JSON200 == nil {
		t.Errorf("renaming = %d %s, want it allowed in any session", res.StatusCode(), res.Body)
	}
}

func TestARegistrationThatProvesNothingRegistersNothing(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	refused := func(t *testing.T, res *management.RegisterMyPasskeyResponse) {
		t.Helper()
		refusedWith(t, "POST /me/passkeys", res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "invalid_passkey", "/credential", "invalid_passkey")
	}
	for name, spoil := range map[string]func(*testkit.Authenticator){
		"another relying party":       func(a *testkit.Authenticator) { a.RPID = "flags.example.com" },
		"a page of another origin":    func(a *testkit.Authenticator) { a.Origin = "http://localhost:9090" },
		"nobody verified as its user": func(a *testkit.Authenticator) { a.UserVerified = false },
		"a backup of an unsynced key": func(a *testkit.Authenticator) { a.BackupEligible = false },
	} {
		t.Run(name, func(t *testing.T) {
			b := signedIn(t, srv, m)
			device := testkit.NewSyncedAuthenticator(passkeyOrigin)
			spoil(device)
			refused(t, finishRegistration(t, b, device.Create(t, beginRegistration(t, b)), nil))
		})
	}
	for _, credential := range []string{`{"id":"x"}`, `"x"`, `[]`} {
		t.Run("no credential but "+credential, func(t *testing.T) {
			b := signedIn(t, srv, m)
			beginRegistration(t, b)
			refused(t, finishRegistration(t, b, json.RawMessage(credential), nil))
		})
	}
	t.Run("a challenge answered already", func(t *testing.T) {
		b := signedIn(t, srv, m)
		device := testkit.NewSyncedAuthenticator(passkeyOrigin)
		device.UserVerified = false
		options := beginRegistration(t, b)
		refused(t, finishRegistration(t, b, device.Create(t, options), nil))
		device.UserVerified = true
		refused(t, finishRegistration(t, b, device.Create(t, options), nil))
	})
	t.Run("a challenge of five minutes ago", func(t *testing.T) {
		b := signedIn(t, srv, m)
		created := testkit.NewSyncedAuthenticator(passkeyOrigin).Create(t, beginRegistration(t, b))
		c.Advance(5 * time.Minute)
		refused(t, finishRegistration(t, b, created, nil))
	})
	t.Run("a challenge to re-authenticate", func(t *testing.T) {
		b := signedIn(t, srv, testkit.NewMember(t, testkit.Pool(t)))
		registerPasskey(t, b, testkit.NewSyncedAuthenticator(passkeyOrigin), "Laptop")
		var request map[string]any
		if err := json.Unmarshal(beginReauthentication(t, b), &request); err != nil {
			t.Fatal(err)
		}
		options, err := json.Marshal(map[string]any{
			"challenge": request["challenge"], "rp": map[string]any{"id": "localhost"},
		})
		if err != nil {
			t.Fatal(err)
		}
		refused(t, finishRegistration(t, b, testkit.NewSyncedAuthenticator(passkeyOrigin).Create(t, options), nil))
	})
	b := signedIn(t, srv, m)
	if got := myPasskeys(t, b); len(got) != 0 {
		t.Errorf("the passkeys = %+v, want none registered", got)
	}
}

func TestARegistrationIsFinishedInTheBrowserThatBeganIt(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	began, other := signedIn(t, srv, m), signedIn(t, srv, m)
	somebody := signedIn(t, srv, testkit.NewMember(t, testkit.Pool(t)))
	created := testkit.NewSyncedAuthenticator(passkeyOrigin).Create(t, beginRegistration(t, began))

	res := finishRegistration(t, other, created, nil)
	refusedWith(t, "a browser without the cookie", res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "invalid_passkey", "/credential", "invalid_passkey")
	beginRegistration(t, other)
	res = finishRegistration(t, other, created, nil)
	refusedWith(t, "a browser with a cookie of its own", res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "invalid_passkey", "/credential", "invalid_passkey")
	somebody.SetCookie(management.CeremonyCookie, began.Cookie(management.CeremonyCookie))
	res = finishRegistration(t, somebody, created, nil)
	refusedWith(t, "another member with the cookie", res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "invalid_passkey", "/credential", "invalid_passkey")

	// None of them used the challenge up.
	if res = finishRegistration(t, began, created, nil); res.JSON201 == nil {
		t.Errorf("the browser that began = %d %s, want the passkey registered", res.StatusCode(), res.Body)
	}
}

func TestACeremonyCookieIsTheBrowsersAlone(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL("https://flags.example.com"), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	b := testkit.NewBrowser(t, srv.URL)
	b.SignIn(t, m.Email, m.Password)
	res := do(b.BeginMyPasskeyRegistrationWithResponse(t.Context()))
	cookies := res.HTTPResponse.Cookies()
	if res.JSON200 == nil || len(cookies) != 1 {
		t.Fatalf("POST /me/passkeys/options = %d %s with cookies %v", res.StatusCode(), res.Body, cookies)
	}
	if c := cookies[0]; c.Name != "__Host-flagnetic_webauthn" || !c.Secure || !c.HttpOnly || c.SameSite != http.SameSiteStrictMode ||
		c.Path != "/" || c.Domain != "" || c.MaxAge != 300 {
		t.Errorf("the cookie = %s, want a __Host- cookie of five minutes no script and no other site reads", c)
	}
	device := testkit.NewSyncedAuthenticator("https://flags.example.com")
	if res := finishRegistration(t, b, device.Create(t, *res.JSON200), nil); res.JSON201 == nil {
		t.Errorf("POST /me/passkeys = %d %s, want it registered for flags.example.com", res.StatusCode(), res.Body)
	}
}

func TestOnlyTheTransportsTheProtocolNamesAreKept(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	b := signedIn(t, srv, testkit.NewMember(t, testkit.Pool(t)))
	device := testkit.NewSecurityKey(passkeyOrigin)
	// No signature covers them, so a browser may say anything.
	device.Transports = []string{"usb", "telepathy", strings.Repeat("x", 10_000), "nfc", "usb"}
	registerPasskey(t, b, device, "YubiKey")
	var asked struct {
		ExcludeCredentials []struct{ Transports []string }
	}
	options := beginRegistration(t, b)
	if err := json.Unmarshal(options, &asked); err != nil || len(asked.ExcludeCredentials) != 1 ||
		!slices.Equal(asked.ExcludeCredentials[0].Transports, []string{"usb", "nfc"}) {
		t.Errorf("the next options = %s (%v), want the passkey reached by usb and nfc", options, err)
	}
}

func TestPasskeysAreBoundToTheHostAsABrowserWritesIt(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL("https://Flags.Example.com:443"), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	b := testkit.NewBrowser(t, srv.URL)
	b.SignIn(t, m.Email, m.Password)
	options := beginRegistration(t, b)
	device := testkit.NewSyncedAuthenticator("https://flags.example.com")
	device.RPID = "flags.example.com"
	if res := finishRegistration(t, b, device.Create(t, options), nil); res.JSON201 == nil {
		t.Errorf("POST /me/passkeys = %d %s, want the passkey of flags.example.com registered", res.StatusCode(), res.Body)
	}
}

func TestAMemberHoldsTenPasskeysAtMost(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	b, late := signedIn(t, srv, m), signedIn(t, srv, m)
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	for range 9 {
		registerPasskey(t, b, device, "Laptop")
	}
	// Begun while there was room for one more, finished when there is none.
	created := device.Create(t, beginRegistration(t, late))
	registerPasskey(t, b, device, "Laptop")
	finish := finishRegistration(t, late, created, nil)
	refusedWith(t, "the eleventh passkey", finish.StatusCode(), finish.Body, finish.ApplicationproblemJSON409, "passkey_limit", "", "")
	begin := do(b.BeginMyPasskeyRegistrationWithResponse(t.Context()))
	refusedWith(t, "options for an eleventh", begin.StatusCode(), begin.Body, begin.ApplicationproblemJSON409, "passkey_limit", "", "")
	if got := myPasskeys(t, b); len(got) != 10 {
		t.Errorf("%d passkeys, want 10", len(got))
	}
}

func TestAMemberRenamesAPasskeyOfTheirs(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	b := signedIn(t, srv, m)
	p := registerPasskey(t, b, testkit.NewSyncedAuthenticator(passkeyOrigin), "Laptop")
	rename := func(b *testkit.Browser, passkey, name string) *management.RenameMyPasskeyResponse {
		return do(b.RenameMyPasskeyWithResponse(t.Context(), passkey, management.PasskeyUpdate{Name: name}))
	}
	for range 2 { // the second changes nothing
		if res := rename(b, p.Id.String(), " Work laptop "); res.JSON200 == nil || res.JSON200.Name != "Work laptop" || res.JSON200.Id != p.Id {
			t.Fatalf("PATCH /me/passkeys/{passkey} = %d %s, want it renamed", res.StatusCode(), res.Body)
		}
	}
	entries := auditOf(t, srv, "passkey.renamed", p.Id.String())
	if len(entries) != 1 || entries[0].Before.(map[string]any)["name"] != "Laptop" || entries[0].After.(map[string]any)["name"] != "Work laptop" {
		t.Errorf("passkey.renamed entries = %+v, want one with both names", entries)
	}

	res := rename(b, p.Id.String(), strings.Repeat("x", 65))
	refusedWith(t, "a name of 65 characters", res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "invalid_passkey", "/name", "too_long")
	finish := finishRegistration(t, b, json.RawMessage(`{}`), new(" "))
	refusedWith(t, "registering under a blank name", finish.StatusCode(), finish.Body, finish.ApplicationproblemJSON422, "invalid_passkey", "/name", "invalid_name")
	somebody := signedIn(t, srv, testkit.NewMember(t, testkit.Pool(t)))
	for name, got := range map[string]*management.RenameMyPasskeyResponse{
		"another member's passkey": rename(somebody, p.Id.String(), "Mine"),
		"no identifier":            rename(b, "laptop", "Mine"),
	} {
		refusedWith(t, name, got.StatusCode(), got.Body, got.ApplicationproblemJSON404, "not_found", "", "")
	}
	if got := passkeyNames(myPasskeys(t, b)); !slices.Equal(got, []string{"Work laptop"}) {
		t.Errorf("the passkeys = %v, want Work laptop", got)
	}
}

func TestAMemberRemovesAPasskeyButNotTheirLastWayIn(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	b := signedIn(t, srv, m)
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	first, second := registerPasskey(t, b, device, "Laptop"), registerPasskey(t, b, device, "Phone")
	remove := func(b *testkit.Browser, passkey string) *management.RemoveMyPasskeyResponse {
		return do(b.RemoveMyPasskeyWithResponse(t.Context(), passkey))
	}
	somebody := signedIn(t, srv, testkit.NewMember(t, testkit.Pool(t)))
	for name, got := range map[string]*management.RemoveMyPasskeyResponse{
		"another member's passkey": remove(somebody, first.Id.String()),
		"no identifier":            remove(b, "laptop"),
	} {
		refusedWith(t, name, got.StatusCode(), got.Body, got.ApplicationproblemJSON404, "not_found", "", "")
	}

	// Without the password, the passkeys are all the member has.
	clearPassword(t, m)
	if res := remove(b, first.Id.String()); res.StatusCode() != http.StatusNoContent {
		t.Fatalf("removing one of two = %d %s, want 204", res.StatusCode(), res.Body)
	}
	res := remove(b, second.Id.String())
	refusedWith(t, "removing the last way in", res.StatusCode(), res.Body, res.ApplicationproblemJSON409, "last_auth_method", "", "")
	if got := passkeyNames(myPasskeys(t, b)); !slices.Equal(got, []string{"Phone"}) {
		t.Errorf("the passkeys = %v, want Phone kept", got)
	}
	entries := auditOf(t, srv, "passkey.removed", first.Id.String())
	if len(entries) != 1 || entries[0].Actor.MemberId == nil || entries[0].Actor.MemberId.String() != m.ID.String() ||
		entries[0].Before.(map[string]any)["name"] != "Laptop" {
		t.Errorf("passkey.removed entries = %+v, want one by the member naming Laptop", entries)
	}
}

func TestAnInstanceAdminRemovesAMembersPasskeys(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	pool := testkit.Pool(t)
	m := testkit.NewMember(t, pool)
	testkit.InstanceAdminToken(t) // the instance is bootstrapped before it has another admin
	admin, token := testkit.NewInstanceAdmin(t, pool)
	asAdmin := testkit.Client(t, srv, token)
	b := signedIn(t, srv, m)
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	first := registerPasskey(t, b, device, "Laptop")
	second, third := registerPasskey(t, b, device, "Phone"), registerPasskey(t, b, device, "YubiKey")
	clearPassword(t, m)

	if res := do(asAdmin.ListMemberPasskeysWithResponse(t.Context(), m.ID.String())); res.JSON200 == nil ||
		!slices.Equal(passkeyNames(res.JSON200.Items), []string{"Laptop", "Phone", "YubiKey"}) {
		t.Fatalf("GET /members/{member}/passkeys = %d %s, want the three", res.StatusCode(), res.Body)
	}
	list := do(b.ListMemberPasskeysWithResponse(t.Context(), m.ID.String()))
	refusedWith(t, "a member who is no instance admin", list.StatusCode(), list.Body, list.ApplicationproblemJSON403, "forbidden", "", "")
	if res := do(asAdmin.RemoveMemberPasskeyWithResponse(t.Context(), m.ID.String(), first.Id.String())); res.StatusCode() != http.StatusNoContent {
		t.Fatalf("removing one = %d %s, want 204", res.StatusCode(), res.Body)
	}
	for range 2 { // the second finds none and records nothing
		if res := do(asAdmin.RemoveMemberPasskeysWithResponse(t.Context(), m.ID.String())); res.StatusCode() != http.StatusNoContent {
			t.Fatalf("removing the last ways in = %d %s, want 204", res.StatusCode(), res.Body)
		}
	}
	if got := myPasskeys(t, b); len(got) != 0 {
		t.Errorf("the passkeys = %+v, want none", got)
	}
	for _, p := range []management.Passkey{first, second, third} {
		entries := auditOf(t, srv, "passkey.removed", p.Id.String())
		if len(entries) != 1 || entries[0].Actor.MemberId == nil || entries[0].Actor.MemberId.String() != admin.ID.String() ||
			entries[0].Before.(map[string]any)["member_email"] != m.Email {
			t.Errorf("passkey.removed entries of %s = %+v, want one by the instance admin naming the member", p.Name, entries)
		}
	}

	gone := do(asAdmin.RemoveMemberPasskeyWithResponse(t.Context(), m.ID.String(), first.Id.String()))
	refusedWith(t, "a passkey removed already", gone.StatusCode(), gone.Body, gone.ApplicationproblemJSON404, "not_found", "", "")
	gone = do(asAdmin.RemoveMemberPasskeyWithResponse(t.Context(), m.ID.String(), "laptop"))
	refusedWith(t, "no identifier", gone.StatusCode(), gone.Body, gone.ApplicationproblemJSON404, "not_found", "", "")
	const nobody = "0192f6c4-0000-7000-8000-000000000000"
	for _, member := range []string{nobody, "ada"} {
		list := do(asAdmin.ListMemberPasskeysWithResponse(t.Context(), member))
		refusedWith(t, "the passkeys of "+member, list.StatusCode(), list.Body, list.ApplicationproblemJSON404, "not_found", "", "")
		all := do(asAdmin.RemoveMemberPasskeysWithResponse(t.Context(), member))
		refusedWith(t, "removing all of "+member, all.StatusCode(), all.Body, all.ApplicationproblemJSON404, "not_found", "", "")
		one := do(asAdmin.RemoveMemberPasskeyWithResponse(t.Context(), member, first.Id.String()))
		refusedWith(t, "removing one of "+member, one.StatusCode(), one.Body, one.ApplicationproblemJSON404, "not_found", "", "")
	}
}

func TestAnInstanceAdminRemovesTheirOwnPasskeysAsAnyMemberDoes(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	pool := testkit.Pool(t)
	testkit.InstanceAdminToken(t) // the instance is bootstrapped before it has another admin
	admin := testkit.NewMember(t, pool, testkit.AsInstanceAdmin())
	b := signedIn(t, srv, admin)
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	registerPasskey(t, b, device, "Laptop")
	removeAll := func(c *management.ClientWithResponses) *management.RemoveMemberPasskeysResponse {
		return do(c.RemoveMemberPasskeysWithResponse(t.Context(), admin.ID.String()))
	}

	res := removeAll(testkit.Client(t, srv, testkit.PersonalToken(t, pool, admin.ID, "script", access.AllScopes()...)))
	refusedWith(t, "their API token", res.StatusCode(), res.Body, res.ApplicationproblemJSON403, "session_required", "", "")
	c.Advance(11 * time.Minute)
	res = removeAll(b.ClientWithResponses)
	refusedWith(t, "a session left open", res.StatusCode(), res.Body, res.ApplicationproblemJSON403, "reauthentication_required", "", "")
	reauthenticateWithPasskey(t, b, device)
	clearPassword(t, admin)
	res = removeAll(b.ClientWithResponses)
	refusedWith(t, "their last way in", res.StatusCode(), res.Body, res.ApplicationproblemJSON409, "last_auth_method", "", "")
	if got := myPasskeys(t, b); len(got) != 1 {
		t.Errorf("%d passkeys, want the one kept", len(got))
	}
}

func TestPasskeysNeedAnAddressTheyCanBeBoundTo(t *testing.T) {
	for name, opts := range map[string][]testkit.ServerOption{
		"no base URL":             nil,
		"a base URL without name": {testkit.WithBaseURL("http://127.0.0.1:8080")},
		"a base URL of one label": {testkit.WithBaseURL("https://flags")},
	} {
		t.Run(name, func(t *testing.T) {
			srv := testkit.StartServer(t, append(opts, withPasskeys())...)
			testkit.InstanceAdminToken(t) // the instance is bootstrapped before it has another admin
			admin := testkit.NewMember(t, testkit.Pool(t), testkit.AsInstanceAdmin())
			b := signedIn(t, srv, admin)
			somebody := testkit.NewMember(t, testkit.Pool(t)).ID.String()
			const passkey = "0192f6c4-0000-7000-8000-000000000000"
			check := func(operation string, status int, body []byte, p *management.Problem) {
				t.Helper()
				refusedWith(t, operation, status, body, p, "passkeys_unavailable", "", "")
			}
			list := do(b.ListMyPasskeysWithResponse(t.Context()))
			check("list", list.StatusCode(), list.Body, list.ApplicationproblemJSON409)
			begin := do(b.BeginMyPasskeyRegistrationWithResponse(t.Context()))
			check("options", begin.StatusCode(), begin.Body, begin.ApplicationproblemJSON409)
			finish := finishRegistration(t, b, json.RawMessage(`{}`), nil)
			check("register", finish.StatusCode(), finish.Body, finish.ApplicationproblemJSON409)
			rename := do(b.RenameMyPasskeyWithResponse(t.Context(), passkey, management.PasskeyUpdate{Name: "x"}))
			check("rename", rename.StatusCode(), rename.Body, rename.ApplicationproblemJSON409)
			remove := do(b.RemoveMyPasskeyWithResponse(t.Context(), passkey))
			check("remove", remove.StatusCode(), remove.Body, remove.ApplicationproblemJSON409)
			members := do(b.ListMemberPasskeysWithResponse(t.Context(), somebody))
			check("a member's list", members.StatusCode(), members.Body, members.ApplicationproblemJSON409)
			all := do(b.RemoveMemberPasskeysWithResponse(t.Context(), somebody))
			check("removing a member's", all.StatusCode(), all.Body, all.ApplicationproblemJSON409)
			reauth := do(b.BeginReauthenticationWithResponse(t.Context()))
			check("options to re-authenticate", reauth.StatusCode(), reauth.Body, reauth.ApplicationproblemJSON409)
			proof := answerReauthentication(t, b, json.RawMessage(`{}`))
			check("re-authenticating", proof.StatusCode(), proof.Body, proof.ApplicationproblemJSON409)
			signIn := do(b.BeginPasskeySignInWithResponse(t.Context(), management.PasskeySignInStart{}))
			check("options to sign in", signIn.StatusCode(), signIn.Body, signIn.ApplicationproblemJSON409)
			answer := answerPasskeySignIn(t, b, json.RawMessage(`{}`))
			check("signing in", answer.StatusCode(), answer.Body, answer.ApplicationproblemJSON409)
			link := *invite(t, b.ClientWithResponses, "No Passkey").Invitation.Url
			joining := do(b.BeginInvitationPasskeyWithResponse(t.Context(), secretOf(link), management.InvitationPasskeyStart{}))
			check("options to accept an invitation", joining.StatusCode(), joining.Body, joining.ApplicationproblemJSON409)
			joined := acceptWithPasskey(t, b, link, json.RawMessage(`{}`), nil)
			check("accepting an invitation", joined.StatusCode(), joined.Body, joined.ApplicationproblemJSON409)
			if got := opened(t, srv, link); got.JSON200 == nil || got.JSON200.PasskeyAllowed {
				t.Errorf("the invitation = %d %s, want no passkey allowed", got.StatusCode(), got.Body)
			}
			if got := do(b.GetAuthMethodsWithResponse(t.Context(), nil)); got.JSON200 == nil || got.JSON200.PasskeySignInAvailable {
				t.Errorf("GET /auth/methods = %d %s, want no passkey sign-in", got.StatusCode(), got.Body)
			}
		})
	}
}

func TestAMemberIsMailedWhenTheirPasskeysChange(t *testing.T) {
	t.Parallel()
	in := startMailingInstance(t, testkit.MailpitOpen, []testkit.ServerOption{withPasskeys(), testkit.WithDefaultLocale("en"), trustLoopback()})
	for _, tt := range []struct {
		locale                     string
		added, removed, removedAll string
		byAdmin                    string
	}{
		{"en", "A passkey of yours was added to Flagnetic", "A passkey of yours was removed from Flagnetic", "Passkeys of yours were removed from Flagnetic", "An instance admin removed"},
		{"ru", "В ваш аккаунт добавлен passkey", "Из вашего аккаунта удалён passkey", "Из вашего аккаунта удалены passkeys", "Администратор инстанса удалил"},
	} {
		t.Run(tt.locale, func(t *testing.T) {
			m := testkit.NewMember(t, in.pool, testkit.WithLocale(tt.locale), testkit.WithDisplayName("Ada Lovelace"))
			addr := someAddress()
			b := fromAddress(t, in.srv, addr)
			b.SignIn(t, m.Email, m.Password)
			device := testkit.NewSyncedAuthenticator(smtpBaseURL)
			n := 0
			// next returns the mail the change just made sent, and fails unless
			// each part names needles.
			next := func(subject string, needles ...string) testkit.ReceivedMail {
				t.Helper()
				n++
				for _, got := range in.mp.AwaitMails(t, m.Email, n) {
					if got.Subject != subject {
						continue
					}
					for _, part := range []string{got.Text, got.HTML} {
						for _, needle := range append(needles, "Ada Lovelace", m.Email, "UTC") {
							if !strings.Contains(part, needle) {
								t.Errorf("the mail %q lacks %q:\n%s", subject, needle, part)
							}
						}
					}
					return got
				}
				t.Fatalf("no mail %q among the %d to %s", subject, n, m.Email)
				return testkit.ReceivedMail{}
			}

			laptop := registerPasskey(t, b, device, "Work laptop")
			next(tt.added, "Work laptop", addr)
			if res := do(b.RemoveMyPasskeyWithResponse(t.Context(), laptop.Id.String())); res.StatusCode() != http.StatusNoContent {
				t.Fatalf("DELETE /me/passkeys/{passkey} = %d: %s", res.StatusCode(), res.Body)
			}
			next(tt.removed, "Work laptop", addr)

			registerPasskey(t, b, device, "Phone")
			n++
			registerPasskey(t, b, device, "YubiKey")
			n++
			if res := do(in.admin.RemoveMemberPasskeysWithResponse(t.Context(), m.ID.String())); res.StatusCode() != http.StatusNoContent {
				t.Fatalf("DELETE /members/{member}/passkeys = %d: %s", res.StatusCode(), res.Body)
			}
			if got := next(tt.removedAll, "Phone", "YubiKey", tt.byAdmin); strings.Contains(got.Text+got.HTML, "127.0.0.1") {
				t.Errorf("the mail names the instance admin's address:\n%s", got.Text)
			}
		})
	}
}

func TestTheRetentionWorkerPurgesCeremoniesNobodyFinished(t *testing.T) {
	c := testkit.Clock()
	pool := testkit.FreshPool(t)
	srv := testkit.StartServer(t, testkit.WithPool(pool), testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, pool)
	abandoned, begun := signedIn(t, srv, m), signedIn(t, srv, m)
	beginRegistration(t, abandoned)
	c.Advance(4 * time.Minute)
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	created := device.Create(t, beginRegistration(t, begun))
	c.Advance(time.Minute)

	purge(t, srv)
	if n := purged(t, srv, "ceremonies"); n != 1 {
		t.Errorf("purged ceremonies = %d, want the one that expired", n)
	}
	if res := finishRegistration(t, begun, created, nil); res.JSON201 == nil {
		t.Errorf("finishing the other = %d %s, want it registered", res.StatusCode(), res.Body)
	}
}
