package sso_test

import (
	"net/http"
	"testing"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// addPasskey registers a passkey of b's member.
func addPasskey(t *testing.T, b *testkit.Browser) {
	t.Helper()
	begun, err := b.BeginMyPasskeyRegistrationWithResponse(t.Context())
	if err != nil || begun.JSON200 == nil {
		t.Fatalf("POST /me/passkeys/options = %v, %v", begun.StatusCode(), err)
	}
	created := testkit.NewSyncedAuthenticator(publicURL).Create(t, *begun.JSON200)
	res, err := b.RegisterMyPasskeyWithResponse(t.Context(), management.PasskeyCreate{Credential: created})
	if err != nil || res.JSON201 == nil {
		t.Fatalf("POST /me/passkeys = %v, %v", res.StatusCode(), err)
	}
}

func TestASignInThroughAProviderIsNeverAskedForAPasskey(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := startIsolated(t)
	testkit.SwitchOn(t, e.pool, access.FeaturePasskeys)
	corp := e.forged(t, idp, nil)
	holder := testkit.NewMember(t, e.pool)
	holderAt := testkit.NewBrowser(t, e.srv.URL)
	holderAt.SignIn(t, holder.Email, holder.Password)
	e.link(t, idp, holderAt, corp, "sub-holder", nil)
	addPasskey(t, holderAt)
	keeper := testkit.NewMember(t, e.pool, testkit.AsInstanceAdmin())
	keeperAt := testkit.NewBrowser(t, e.srv.URL)
	keeperAt.SignIn(t, keeper.Email, keeper.Password)
	addPasskey(t, keeperAt)
	if res := putSettings(t, keeperAt.ClientWithResponses, func(s *management.AuthSettings) {
		s.PasskeyRequired = ptr(management.PasskeyRequirementEveryone)
	}); res.JSON200 == nil {
		t.Fatalf("requiring passkeys = %d %s", res.StatusCode(), res.Body)
	}
	if res := passwordSignIn(t, e.env, holder.Email, holder.Password); res.StatusCode() != http.StatusUnauthorized {
		t.Fatalf("the password alone = %d %s, want 401", res.StatusCode(), res.Body)
	}

	for who, claims := range map[string]map[string]any{
		"a member who holds a passkey":               {"sub": "sub-holder", "email": holder.Email},
		"a new member of whom a passkey is required": {"sub": "sub-new", "email": uniqueEmail()},
	} {
		idp.NextClaims(claims)
		b := e.signInAs(t, testkit.NewBrowser(t, e.srv.URL), corp)
		if signedIn(t, b) == nil {
			t.Errorf("%s: no session opened through the provider", who)
			continue
		}
		sessions, err := b.ListMySessionsWithResponse(t.Context())
		if err != nil || sessions.JSON200 == nil {
			t.Fatalf("GET /me/sessions = %v, %v", sessions.StatusCode(), err)
		}
		for _, s := range sessions.JSON200.Items {
			if s.Current && (s.Method != management.SessionMethodOidc || s.SecondFactor != nil) {
				t.Errorf("%s: the session = %+v, want one through the provider with no second factor", who, s)
			}
		}
	}
}
