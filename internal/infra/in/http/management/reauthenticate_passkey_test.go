package management_test

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/netip"
	"testing"
	"time"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// beginReauthentication returns the request options b is answered with.
func beginReauthentication(t *testing.T, b *testkit.Browser) json.RawMessage {
	t.Helper()
	res := do(b.BeginReauthenticationWithResponse(t.Context()))
	if res.JSON200 == nil {
		t.Fatalf("POST /me/reauthenticate/options = %d: %s", res.StatusCode(), res.Body)
	}
	return *res.JSON200
}

func answerReauthentication(t *testing.T, b *testkit.Browser, credential json.RawMessage) *management.ReauthenticateResponse {
	t.Helper()
	return do(b.ReauthenticateWithResponse(t.Context(), management.Reauthentication{Credential: &credential}))
}

// reauthenticateWithPasskey re-authenticates b with a passkey on device, and
// fails unless it is accepted.
func reauthenticateWithPasskey(t *testing.T, b *testkit.Browser, device *testkit.Authenticator) {
	t.Helper()
	if res := answerReauthentication(t, b, device.Get(t, beginReauthentication(t, b))); res.StatusCode() != http.StatusNoContent {
		t.Fatalf("POST /me/reauthenticate with a passkey = %d: %s", res.StatusCode(), res.Body)
	}
}

func wantWrongPasskey(t *testing.T, name string, res *management.ReauthenticateResponse) {
	t.Helper()
	refusedWith(t, name, res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "invalid_credentials", "/credential", "invalid_credentials")
}

func TestAPasskeyReauthenticatesTheSessionItIsUsedIn(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	b, other := signedIn(t, srv, m), signedIn(t, srv, m)
	device := testkit.NewSecurityKey(passkeyOrigin)
	p := registerPasskey(t, b, device, "YubiKey")
	c.Advance(time.Hour)

	var asked struct {
		RPID             string `json:"rpId"`
		UserVerification string
		AllowCredentials []struct{ ID string }
	}
	options := beginReauthentication(t, b)
	if err := json.Unmarshal(options, &asked); err != nil || asked.RPID != "localhost" || asked.UserVerification != "required" || len(asked.AllowCredentials) != 1 {
		t.Errorf("the options = %s (%v), want a verified use of the one passkey held", options, err)
	}
	if res := answerReauthentication(t, b, device.Get(t, options)); res.StatusCode() != http.StatusNoContent {
		t.Fatalf("POST /me/reauthenticate = %d %s, want 204", res.StatusCode(), res.Body)
	}
	if got := currentOf(t, mySessions(t, b)); !got.AuthenticatedAt.Equal(c.Now()) {
		t.Errorf("authenticated_at = %v, want now, %v", got.AuthenticatedAt, c.Now())
	}
	if got := currentOf(t, mySessions(t, other)); got.AuthenticatedAt.Equal(c.Now()) {
		t.Error("the passkey re-authenticated another device of the member too")
	}
	if got := myPasskeys(t, b); got[0].LastUsedAt == nil || !got[0].LastUsedAt.Equal(c.Now()) {
		t.Errorf("last_used_at = %v, want now", got[0].LastUsedAt)
	}
	entries := auditOf(t, srv, "auth.reauthenticated", m.ID.String())
	if len(entries) != 1 {
		t.Fatalf("auth.reauthenticated entries = %+v, want one", entries)
	}
	if after := entries[0].After.(map[string]any); after["method"] != "passkey" || after["passkey_id"] != p.Id.String() || after["email"] != m.Email {
		t.Errorf("entry after = %v, want the method passkey and which", after)
	}
	if res := do(b.RemoveMyPasskeyWithResponse(t.Context(), p.Id.String())); res.StatusCode() != http.StatusNoContent {
		t.Errorf("removing the passkey, re-authenticated = %d %s, want 204", res.StatusCode(), res.Body)
	}
}

func TestThePasswordAloneOfAPasskeyHolderDoesNotReauthenticate(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	b := signedIn(t, srv, m)
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	p := registerPasskey(t, b, device, "Laptop")

	// The right one and wrong ones are answered alike, and lock nothing.
	for _, password := range []string{m.Password, wrongPassword, wrongPassword, wrongPassword, wrongPassword, wrongPassword} {
		res := reauthenticate(t, b, password)
		refusedWith(t, "a password", res.StatusCode(), res.Body, res.ApplicationproblemJSON401, "second_factor_required", "", "")
	}
	wantSignedIn(t, b, "the session refused")
	confirmedIn(t, srv, m, device)
	if res := do(b.RemoveMyPasskeyWithResponse(t.Context(), p.Id.String())); res.StatusCode() != http.StatusNoContent {
		t.Fatalf("DELETE /me/passkeys/{passkey} = %d %s", res.StatusCode(), res.Body)
	}
	if res := reauthenticate(t, b, m.Password); res.StatusCode() != http.StatusNoContent {
		t.Errorf("the password once no passkey is held = %d %s, want 204", res.StatusCode(), res.Body)
	}
}

func TestAPasskeyThatProvesNothingDoesNotReauthenticate(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	registerPasskey(t, signedIn(t, srv, m), device, "Laptop")
	signedInAt := c.Now()

	for name, spoil := range map[string]func(*testkit.Authenticator){
		"another relying party":       func(a *testkit.Authenticator) { a.RPID = "flags.example.com" },
		"a page of another origin":    func(a *testkit.Authenticator) { a.Origin = "http://localhost:9090" },
		"nobody verified as its user": func(a *testkit.Authenticator) { a.UserVerified = false },
		"another kind of passkey":     func(a *testkit.Authenticator) { a.BackupEligible, a.BackedUp = false, false },
	} {
		t.Run(name, func(t *testing.T) {
			b := confirmedIn(t, srv, m, device)
			spoiled := *device
			spoil(&spoiled)
			wantWrongPasskey(t, name, answerReauthentication(t, b, spoiled.Get(t, beginReauthentication(t, b))))
		})
	}
	t.Run("a passkey of another member", func(t *testing.T) {
		theirs := testkit.NewSyncedAuthenticator(passkeyOrigin)
		registerPasskey(t, signedIn(t, srv, testkit.NewMember(t, testkit.Pool(t))), theirs, "Laptop")
		b := confirmedIn(t, srv, m, device)
		wantWrongPasskey(t, "their passkey", answerReauthentication(t, b, theirs.GetUnasked(t, beginReauthentication(t, b))))
	})
	t.Run("no credential at all", func(t *testing.T) {
		b := confirmedIn(t, srv, m, device)
		beginReauthentication(t, b)
		wantWrongPasskey(t, "an empty object", answerReauthentication(t, b, json.RawMessage(`{}`)))
	})
	t.Run("an answer sent twice", func(t *testing.T) {
		b := confirmedIn(t, srv, m, device)
		answer := device.Get(t, beginReauthentication(t, b))
		if res := answerReauthentication(t, b, answer); res.StatusCode() != http.StatusNoContent {
			t.Fatalf("the first = %d %s, want 204", res.StatusCode(), res.Body)
		}
		wantWrongPasskey(t, "the second", answerReauthentication(t, b, answer))
	})
	t.Run("an answer from another browser", func(t *testing.T) {
		began, other := confirmedIn(t, srv, m, device), confirmedIn(t, srv, m, device)
		answer := device.Get(t, beginReauthentication(t, began))
		wantWrongPasskey(t, "the other browser", answerReauthentication(t, other, answer))
		if res := answerReauthentication(t, began, answer); res.StatusCode() != http.StatusNoContent {
			t.Errorf("the browser that began = %d %s, want 204: the other changed nothing", res.StatusCode(), res.Body)
		}
	})
	t.Run("a challenge of five minutes ago", func(t *testing.T) {
		b := confirmedIn(t, srv, m, device)
		answer := device.Get(t, beginReauthentication(t, b))
		c.Advance(5 * time.Minute)
		wantWrongPasskey(t, "the late answer", answerReauthentication(t, b, answer))
		if got := currentOf(t, mySessions(t, b)); !got.AuthenticatedAt.Equal(signedInAt) {
			t.Errorf("authenticated_at = %v, want the sign-in at %v", got.AuthenticatedAt, signedInAt)
		}
	})
}

func TestACopyOfADeviceBoundPasskeyIsRefusedAndLogged(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	b := signedIn(t, srv, testkit.NewMember(t, testkit.Pool(t)))
	device := testkit.NewSecurityKey(passkeyOrigin)
	p := registerPasskey(t, b, device, "YubiKey")
	copied := *device
	reauthenticateWithPasskey(t, b, device)
	reauthenticateWithPasskey(t, b, device)

	wantWrongPasskey(t, "the copy, behind the original", answerReauthentication(t, b, copied.Get(t, beginReauthentication(t, b))))
	logged := srv.Logs.Find("passkey refused: its signature count did not grow, so a copy of it may be in use")
	if len(logged) != 1 || logged[0].Attrs["passkey_id"] != p.Id.String() {
		t.Errorf("logged %+v, want one record naming the passkey", logged)
	}
	reauthenticateWithPasskey(t, b, device)
}

func TestWrongPasskeysThrottleTheAddressAndLockNoEmail(t *testing.T) {
	c := testkit.Clock()
	srv := testkit.StartServer(t, testkit.WithClock(c), testkit.WithBaseURL(passkeyOrigin), trustLoopback(), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	addr := someAddress()
	b := fromAddress(t, srv, addr)
	b.SignIn(t, m.Email, m.Password)
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	registerPasskey(t, b, device, "Laptop")

	throttled := false
	for range 200 {
		res := answerReauthentication(t, b, json.RawMessage(`{}`))
		if p := res.ApplicationproblemJSON429; p != nil {
			if throttled = p.Code == "rate_limited"; !throttled {
				t.Fatalf("refused %s, want the address throttled and the email not locked", p.Code)
			}
			break
		}
		wantWrongPasskey(t, "no credential", res)
	}
	if !throttled {
		t.Fatal("two hundred wrong answers from one address were not throttled")
	}
	elsewhere := fromAddress(t, srv, someAddress())
	givePassword(t, elsewhere, m.Email, m.Password, owesSecondFactor)
	confirmWith(t, elsewhere, device)
	reauthenticateWithPasskey(t, elsewhere, device)
}

func TestReauthenticatingTakesOneProof(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	m := testkit.NewMember(t, testkit.Pool(t))
	b := signedIn(t, srv, m)
	none := do(b.ReauthenticateWithResponse(t.Context(), management.Reauthentication{}))
	refusedWith(t, "no proof", none.StatusCode(), none.Body, none.ApplicationproblemJSON422, "invalid", "/password", "required")
	credential := json.RawMessage(`{}`)
	both := do(b.ReauthenticateWithResponse(t.Context(), management.Reauthentication{Credential: &credential, Password: &m.Password}))
	refusedWith(t, "two proofs", both.StatusCode(), both.Body, both.ApplicationproblemJSON422, "invalid", "/password", "not_allowed")
	begin := do(b.BeginReauthenticationWithResponse(t.Context()))
	refusedWith(t, "options for a member without a passkey", begin.StatusCode(), begin.Body, begin.ApplicationproblemJSON409, "no_passkey", "", "")
}

func TestAPasskeyDoesNotVouchForAnEmailInAnEnforcedDomain(t *testing.T) {
	c := testkit.Clock()
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys(), testkit.WithClock(c)})
	m := testkit.NewMember(t, in.pool, testkit.WithEmail("ann@corp.example"))
	b := signedIn(t, in.srv, m)
	device := testkit.NewSyncedAuthenticator(smtpBaseURL)
	registerPasskey(t, b, device, "Laptop")
	answer := device.Get(t, beginReauthentication(t, b))

	provider := corporate(providerSlug())
	provider.Domains = &[]string{"corp.example"}
	corp := createProvider(t, in.session(t), provider).Slug
	settings := do(in.admin.GetAuthSettingsWithResponse(t.Context())).JSON200
	if settings == nil {
		t.Fatal("GET /instance/auth-settings answered nothing")
	}
	settings.SsoEnforcedDomains = []management.SsoEnforcedDomain{{Domain: "corp.example", Provider: corp}}
	if res := do(in.session(t).UpdateAuthSettingsWithResponse(t.Context(), *settings)); res.JSON200 == nil {
		t.Fatalf("enforcing corp.example = %d: %s", res.StatusCode(), res.Body)
	}
	// Enforcing ended the session the password opened, so the member signs in
	// through the provider, in the same browser.
	store := pgaccess.NewStore(in.pool)
	sso := appaccess.NewSSO(store, store, testkit.Record(in.pool), c, id.NewSource(c), rand.Reader,
		secret.NewKeyring(secret.New(testkit.SecretKey)).Key(secret.UseSessionCookie))
	if err := postgres.NewTransactor(in.pool).Within(t.Context(), func(ctx context.Context) error {
		cookie, err := sso.OpenSession(ctx, appaccess.SSOSignIn{
			Member: access.Member{ID: m.ID, Email: m.Email}, Method: access.SignInOIDC, Provider: corp, ClientIP: netip.MustParseAddr("203.0.113.7"),
		})
		b.SetCookie(management.SecureSessionCookie, cookie.Reveal())
		return err
	}); err != nil {
		t.Fatal(err)
	}
	begin := do(b.BeginReauthenticationWithResponse(t.Context()))
	refusedWith(t, "options", begin.StatusCode(), begin.Body, begin.ApplicationproblemJSON403, "sso_required", "", "")
	res := answerReauthentication(t, b, answer)
	refusedWith(t, "the passkey", res.StatusCode(), res.Body, res.ApplicationproblemJSON403, "sso_required", "", "")
}
