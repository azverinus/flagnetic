package management_test

import (
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	pgidentity "github.com/azverinus/flagnetic/internal/infra/out/postgres/identity"
	"github.com/azverinus/flagnetic/internal/shared/secret"
	"github.com/azverinus/flagnetic/internal/testkit"
)

func codeForge(slug string) management.AuthProviderCreate {
	return management.AuthProviderCreate{
		Slug: slug, Kind: new(management.AuthProviderKindOauth2), DisplayName: "Code forge", Domains: &[]string{"example.com"},
		AuthorizationUrl: ptr("https://forge.example.com/login/authorize"), TokenUrl: ptr("https://forge.example.com/login/token"),
		UserinfoUrl: ptr("https://api.forge.example.com/user?format=json"),
		ClientId:    ptr("flagnetic"), ClientSecret: ptr("client-secret-" + rand.Text()),
	}
}

func TestAnOAuth2ProviderIsCreatedWithTheNamesOfTheFieldsItReads(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(providerBaseURL), testkit.WithProviderFeatures())
	admin := testkit.InstanceAdminSession(t, srv)
	slug := providerSlug()
	body := codeForge(slug)

	p := createProvider(t, admin, body)

	if p.Kind != management.AuthProviderKindOauth2 || !p.Enabled || !p.Complete || p.Issuer != nil || p.SignRequests != nil {
		t.Errorf("created %+v", p)
	}
	if *p.AuthorizationUrl != *body.AuthorizationUrl || *p.TokenUrl != *body.TokenUrl || *p.UserinfoUrl != *body.UserinfoUrl ||
		*p.ClientId != "flagnetic" || !*p.ClientSecretSet || !*p.RequireVerifiedEmail {
		t.Errorf("OAuth2 part %s", raw(p))
	}
	if p.Scopes == nil || *p.Scopes == nil || len(*p.Scopes) != 0 {
		t.Errorf("scopes = %v, want none: OAuth2 names no scope every provider knows", p.Scopes)
	}
	if c := p.Claims; c == nil || *c.Subject != "id" || c.Email != "email" || *c.EmailVerified != "email_verified" || c.Name != "name" || c.Groups != "groups" {
		t.Errorf("claims = %s", raw(p.Claims))
	}
	if p.RedirectUri == nil || *p.RedirectUri != providerBaseURL+"/sso/"+slug+"/callback" {
		t.Errorf("redirect_uri = %v", p.RedirectUri)
	}
	got := do(admin.GetAuthProviderWithResponse(t.Context(), slug))
	if got.JSON200 == nil || raw(*got.JSON200) != raw(p) {
		t.Errorf("GET = %d: %s, want what creating it answered", got.StatusCode(), got.Body)
	}
	_, _, after := providerEntry(t, srv, "auth_provider.created", p)
	claims, _ := after["claims"].(map[string]any)
	if after["client_secret"] != "[redacted]" || after["token_url"] != *body.TokenUrl || after["authorization_url"] != *body.AuthorizationUrl ||
		after["userinfo_url"] != *body.UserinfoUrl || claims["subject"] != "id" || claims["email_verified"] != "email_verified" {
		t.Errorf("auth_provider.created records %v", after)
	}
}

func TestAnOAuth2ProviderStartsAsADraftAndIsEnabledOnceNothingIsMissing(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(providerBaseURL), testkit.WithProviderFeatures())
	admin := testkit.InstanceAdminSession(t, srv)
	slug := providerSlug()
	p := createProvider(t, admin, management.AuthProviderCreate{Slug: slug, Kind: new(management.AuthProviderKindOauth2), DisplayName: "Code forge"})
	all := []string{"authorization_url", "token_url", "userinfo_url", "client_id", "client_secret", "domains"}
	if p.Enabled || p.Complete || !slices.Equal(p.Missing, all) || p.TokenUrl != nil || *p.ClientSecretSet {
		t.Errorf("draft = %s", raw(p))
	}
	enable := do(admin.EnableAuthProviderWithResponse(t.Context(), slug))
	assertIncomplete(t, "enabling it", enable.StatusCode(), enable.Body, http.StatusConflict, all...)
	test := do(admin.TestAuthProviderWithResponse(t.Context(), slug))
	assertIncomplete(t, "testing it", test.StatusCode(), test.Body, http.StatusConflict, all...)

	whole := codeForge(slug)
	testkit.RecordSecret(*whole.ClientSecret)
	res := patchProvider(t, admin, slug, 1, management.AuthProviderPatch{
		AuthorizationUrl: whole.AuthorizationUrl, TokenUrl: whole.TokenUrl, UserinfoUrl: whole.UserinfoUrl,
		ClientId: whole.ClientId, ClientSecret: whole.ClientSecret, Domains: whole.Domains,
	})
	if res.JSON200 == nil || !res.JSON200.Complete || res.JSON200.Enabled {
		t.Fatalf("PATCH = %d: %s", res.StatusCode(), res.Body)
	}
	enable = do(admin.EnableAuthProviderWithResponse(t.Context(), slug))
	if enable.JSON200 == nil || !enable.JSON200.Enabled {
		t.Fatalf("enabling it complete = %d: %s", enable.StatusCode(), enable.Body)
	}
}

func TestAnOAuth2ClientSecretIsSealedForItsPurposeAndAskedForAgainWhereItWouldGoElsewhere(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(providerBaseURL), testkit.WithProviderFeatures())
	admin := testkit.InstanceAdminSession(t, srv)
	slug := providerSlug()
	body := codeForge(slug)
	createProvider(t, admin, body)
	store := pgidentity.NewStore(testkit.Pool(t))
	keyring := secret.NewKeyring(secret.New(testkit.SecretKey))
	opened := func() string {
		t.Helper()
		p, err := store.Provider(t.Context(), slug)
		if err != nil {
			t.Fatal(err)
		}
		row := secret.Row("auth_providers", p.ID.String())
		if _, err = keyring.Open(secret.PurposeOIDCClientSecret, p.OAuth2.SealedClientSecret, row); err == nil {
			t.Error("the secret opens as an OIDC client's")
		}
		plain, err := keyring.Open(secret.PurposeOAuth2ClientSecret, p.OAuth2.SealedClientSecret, row)
		if err != nil {
			t.Fatal(err)
		}
		return string(plain)
	}

	for name, patch := range map[string]management.AuthProviderPatch{
		"token address": {TokenUrl: ptr("https://elsewhere.example.com/token")}, "client ID": {ClientId: ptr("another")},
	} {
		res := patchProvider(t, admin, slug, 1, patch)
		p := assertProblem(t, "another "+name, res.StatusCode(), res.Body, http.StatusUnprocessableEntity, "invalid_auth_provider")
		if p.Errors == nil || len(*p.Errors) != 1 || (*p.Errors)[0].Pointer != "/client_secret" {
			t.Errorf("another %s: violations %s", name, raw(p.Errors))
		}
	}
	res := patchProvider(t, admin, slug, 1, management.AuthProviderPatch{
		AuthorizationUrl: ptr("https://forge.example.com/authorize"), UserinfoUrl: ptr("https://api.forge.example.com/v2/user"),
		Scopes: &[]string{"read:user"}, RequireVerifiedEmail: ptr(false),
		Claims: &management.AuthProviderClaimsPatch{Subject: ptr("uid"), EmailVerified: ptr("confirmed")},
	})
	if res.JSON200 == nil || opened() != *body.ClientSecret {
		t.Fatalf("an edit that keeps where the secret goes = %d: %s", res.StatusCode(), res.Body)
	}
	if p := res.JSON200; *p.AuthorizationUrl != "https://forge.example.com/authorize" || *p.UserinfoUrl != "https://api.forge.example.com/v2/user" ||
		!slices.Equal(*p.Scopes, []string{"read:user"}) || *p.RequireVerifiedEmail || *p.Claims.Subject != "uid" || *p.Claims.EmailVerified != "confirmed" ||
		p.Claims.Email != "email" {
		t.Errorf("edited = %s", raw(p))
	}

	replacement := "replacement-" + rand.Text()
	testkit.RecordSecret(replacement)
	res = patchProvider(t, admin, slug, 2, management.AuthProviderPatch{TokenUrl: ptr("https://elsewhere.example.com/token"), ClientSecret: &replacement})
	if res.JSON200 == nil || strings.Contains(string(res.Body), replacement) || opened() != replacement {
		t.Fatalf("another token address with its secret = %d: %s", res.StatusCode(), res.Body)
	}
	if same := patchProvider(t, admin, slug, 3, management.AuthProviderPatch{TokenUrl: ptr("https://elsewhere.example.com/token")}); same.JSON200 == nil || same.JSON200.Version != 3 {
		t.Errorf("an edit that changes nothing = %d: %s", same.StatusCode(), same.Body)
	}
}

func TestAnOAuth2ProviderIsRefusedForEachRuleItBreaks(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(providerBaseURL), testkit.WithProviderFeatures())
	admin := testkit.InstanceAdminSession(t, srv)
	for name, tc := range map[string]struct {
		change  func(*management.AuthProviderCreate)
		code    string
		pointer string
	}{
		"plain http to authorize": {func(b *management.AuthProviderCreate) { b.AuthorizationUrl = ptr("http://forge.example.com/a") }, "insecure_url", "/authorization_url"},
		"plain http for tokens":   {func(b *management.AuthProviderCreate) { b.TokenUrl = ptr("http://10.0.0.5/t") }, "insecure_url", "/token_url"},
		"plain http user info":    {func(b *management.AuthProviderCreate) { b.UserinfoUrl = ptr("http://forge.example.com/u") }, "insecure_url", "/userinfo_url"},
		"a relative address":      {func(b *management.AuthProviderCreate) { b.TokenUrl = ptr("/token") }, "invalid_auth_provider", "/token_url"},
		"an issuer":               {func(b *management.AuthProviderCreate) { b.Issuer = ptr("https://forge.example.com") }, "invalid_auth_provider", "/issuer"},
		"a SAML setting":          {func(b *management.AuthProviderCreate) { b.SignRequests = ptr(true) }, "invalid_auth_provider", "/sign_requests"},
		"a blank subject field": {func(b *management.AuthProviderCreate) {
			b.Claims = &management.AuthProviderClaimsPatch{Subject: ptr(" ")}
		}, "invalid_auth_provider", "/claims/subject"},
		"an address of an OIDC provider": {func(b *management.AuthProviderCreate) {
			*b = corporate(b.Slug)
			b.TokenUrl = ptr("https://forge.example.com/t")
		}, "invalid_auth_provider", "/token_url"},
		"the subject field of an OIDC provider": {func(b *management.AuthProviderCreate) {
			*b = corporate(b.Slug)
			b.Claims = &management.AuthProviderClaimsPatch{Subject: ptr("oid")}
		}, "invalid_auth_provider", "/claims/subject"},
	} {
		body := codeForge(providerSlug())
		tc.change(&body)
		res := do(admin.CreateAuthProviderWithResponse(t.Context(), body))
		p := assertProblem(t, name, res.StatusCode(), res.Body, http.StatusUnprocessableEntity, tc.code)
		if p.Errors == nil || !slices.ContainsFunc(*p.Errors, func(v management.Violation) bool { return v.Pointer == tc.pointer }) {
			t.Errorf("%s: violations %s, want one at %s", name, raw(p.Errors), tc.pointer)
		}
	}
}

// Any answer shows the address is there: a token address refuses a GET, and a
// user-info address a request without a token.
func TestTestingAnOAuth2ProviderReportsEachAddress(t *testing.T) {
	idp := testkit.StartFakeOAuth2(t)
	srv := testkit.StartServer(t, testkit.WithBaseURL(providerBaseURL), testkit.WithProviderFeatures())
	admin := testkit.InstanceAdminSession(t, srv)
	away := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("the test followed a redirect") }))
	t.Cleanup(away.Close)
	login := httptest.NewServer(http.RedirectHandler(away.URL, http.StatusFound))
	t.Cleanup(login.Close)
	slug := providerSlug()
	body := codeForge(slug)
	body.AuthorizationUrl, body.TokenUrl, body.UserinfoUrl, body.Enabled = &login.URL, &idp.TokenURL, &idp.UserInfoURL, ptr(false)
	createProvider(t, admin, body)

	res := do(admin.TestAuthProviderWithResponse(t.Context(), slug))
	if res.JSON200 == nil {
		t.Fatalf("POST .../test = %d: %s", res.StatusCode(), res.Body)
	}
	for name, tc := range map[string]struct {
		got    *management.AuthProviderEndpointTest
		status int
	}{
		"authorization_url": {res.JSON200.AuthorizationUrl, http.StatusFound}, "token_url": {res.JSON200.TokenUrl, http.StatusMethodNotAllowed},
		"userinfo_url": {res.JSON200.UserinfoUrl, http.StatusUnauthorized},
	} {
		if tc.got == nil || !tc.got.Reachable || tc.got.Status == nil || *tc.got.Status != tc.status || tc.got.Failure != nil {
			t.Errorf("%s = %s, want reachable with %d", name, raw(tc.got), tc.status)
		}
	}

	if edit := patchProvider(t, admin, slug, 1, management.AuthProviderPatch{UserinfoUrl: ptr("http://127.0.0.1:1/user")}); edit.JSON200 == nil {
		t.Fatalf("PATCH = %d: %s", edit.StatusCode(), edit.Body)
	}
	res = do(admin.TestAuthProviderWithResponse(t.Context(), slug))
	assertProblem(t, "an address nobody listens on", res.StatusCode(), res.Body, http.StatusBadGateway, "provider_unreachable")
	var found struct {
		Failure          string                              `json:"failure"`
		AuthorizationURL management.AuthProviderEndpointTest `json:"authorization_url"`
		TokenURL         management.AuthProviderEndpointTest `json:"token_url"`
		UserinfoURL      management.AuthProviderEndpointTest `json:"userinfo_url"`
	}
	if err := json.Unmarshal(res.Body, &found); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(found.Failure, "userinfo_url: ") || !found.AuthorizationURL.Reachable || !found.TokenURL.Reachable ||
		found.UserinfoURL.Reachable || found.UserinfoURL.Failure == nil || *found.UserinfoURL.Failure == "" || found.UserinfoURL.Status != nil {
		t.Errorf("the refusal reports %s", res.Body)
	}
}

func TestTestingAProviderOfAnOAuth2PresetAsksThePresetsAddresses(t *testing.T) {
	for preset, startIDP := range map[management.AuthProviderPreset]func(testing.TB) *testkit.FakeOAuth2{
		management.AuthProviderPresetGithub: testkit.StartFakeGitHub, management.AuthProviderPresetYandex: testkit.StartFakeYandex,
	} {
		t.Run(string(preset), func(t *testing.T) {
			srv := testkit.StartServer(t, testkit.WithBaseURL(providerBaseURL), testkit.WithProviderFeatures(), testkit.WithFakeOAuth2(startIDP(t)))
			admin := testkit.InstanceAdminSession(t, srv)
			slug := providerSlug()
			createProvider(t, admin, management.AuthProviderCreate{Slug: slug, Preset: &preset, DisplayName: "Corporate"})
			res := do(admin.TestAuthProviderWithResponse(t.Context(), slug))
			if res.JSON200 == nil || !res.JSON200.AuthorizationUrl.Reachable || !res.JSON200.TokenUrl.Reachable ||
				*res.JSON200.UserinfoUrl.Status != http.StatusUnauthorized {
				t.Errorf("POST .../test of the draft = %d: %s", res.StatusCode(), res.Body)
			}
		})
	}
}
