package identity_test

import (
	"errors"
	"maps"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/identity"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

func TestALinkAttemptReturnsToThePageItWasStartedFromOrToTheSettings(t *testing.T) {
	member, session := id.New[identity.Member](id.NewSource(clock.System{})), id.New[identity.Session](id.NewSource(clock.System{}))
	for name, tc := range map[string]struct{ returnTo, want string }{
		"a path of the site":  {"/settings/profile?tab=a", "/settings/profile?tab=a"},
		"the home page":       {"/", "/"},
		"none":                {"", "/settings"},
		"another site":        {"https://evil.example/x", "/settings"},
		"a protocol-relative": {"//evil.example", "/settings"},
		"a backslash":         {`/\evil.example`, "/settings"},
	} {
		t.Run(name, func(t *testing.T) {
			a := identity.NewLinkAttempt(id.New[identity.Attempt](id.NewSource(clock.System{})), id.New[identity.Provider](id.NewSource(clock.System{})),
				member, session, tc.returnTo, "", identity.Secrets{}, time.Now())
			if a.ReturnTo != tc.want || a.Intent != identity.IntentLink || a.Member != member || a.Session != session {
				t.Errorf("link attempt = %+v, want it to return to %q for %v in %v", a, tc.want, member, session)
			}
		})
	}
}

func TestAReauthenticationAttemptIsBoundToItsMemberAndSession(t *testing.T) {
	ids := id.NewSource(clock.System{})
	member, session := id.New[identity.Member](ids), id.New[identity.Session](ids)
	a := identity.NewReauthenticationAttempt(id.New[identity.Attempt](ids), id.New[identity.Provider](ids), member, session,
		"https://evil.example/x", "_request", identity.Secrets{Nonce: "n", CodeVerifier: "v"}, time.Now())
	if a.Intent != identity.IntentReauthenticate || a.Member != member || a.Session != session || a.ReturnTo != "/settings" {
		t.Errorf("attempt = %+v, want a re-authentication of the member in the session, returning to the settings", a)
	}
	if a.RequestID != "_request" || a.Nonce != "" || a.CodeVerifier != "" {
		t.Errorf("attempt = %+v, want a SAML request and neither nonce nor verifier", a)
	}
}

func TestOnlyASignInMadeForItAnswersAReauthentication(t *testing.T) {
	started := time.Date(2026, 12, 6, 10, 0, 0, 0, time.UTC)
	at := func(d time.Duration) *time.Time { v := started.Add(d); return &v }
	for name, tc := range map[string]struct {
		intent identity.Intent
		at     *time.Time
		stale  bool
	}{
		"after it started":                  {identity.IntentReauthenticate, at(time.Minute), false},
		"before it, within the clock skew":  {identity.IntentReauthenticate, at(-2 * time.Minute), false},
		"before it, beyond the clock skew":  {identity.IntentReauthenticate, at(-2*time.Minute - time.Second), true},
		"at a time the provider leaves out": {identity.IntentReauthenticate, nil, false},
		"long before a sign-in":             {identity.IntentLogin, at(-time.Hour), false},
		"long before a link":                {identity.IntentLink, at(-time.Hour), false},
	} {
		t.Run(name, func(t *testing.T) {
			err := identity.Attempt{Intent: tc.intent, CreatedAt: started}.CheckAuthentication(identity.VerifiedClaims{AuthenticatedAt: tc.at})
			if errors.Is(err, identity.ErrStaleAuthentication) != tc.stale || (err != nil) != tc.stale {
				t.Errorf("CheckAuthentication = %v, want stale %v", err, tc.stale)
			}
		})
	}
}

func TestAProviderIsAskedForAFreshSignInWithAPromptItDocuments(t *testing.T) {
	for issuer, want := range map[string]string{"https://idp.example.com": "login", "https://accounts.google.com": "select_account"} {
		if got := identity.FreshSignInPrompt(issuer); got != want {
			t.Errorf("prompt at %s = %q, want %q", issuer, got, want)
		}
	}
}

func TestAnOAuth2ProviderIsAskedForAFreshSignInWithWhatItDocuments(t *testing.T) {
	for preset, want := range map[identity.Preset]map[string]string{
		"": {"prompt": "login"}, identity.PresetGitHub: {"prompt": "select_account"}, identity.PresetYandex: {"force_confirm": "yes"},
	} {
		if got := (identity.Provider{Preset: preset}).FreshSignInParams(); !maps.Equal(got, want) {
			t.Errorf("preset %q is asked with %v, want %v", preset, got, want)
		}
	}
}
