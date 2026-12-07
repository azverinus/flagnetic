package management_test

import (
	"crypto/rand"
	"net/http"
	"slices"
	"testing"

	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// assertIncomplete checks a refusal is provider_incomplete naming missing.
func assertIncomplete(t *testing.T, name string, status int, body []byte, wantStatus int, missing ...string) {
	t.Helper()
	p := assertProblem(t, name, status, body, wantStatus, "provider_incomplete")
	if p.Missing == nil || !slices.Equal(*p.Missing, missing) {
		t.Errorf("%s: missing = %s, want %v", name, raw(p.Missing), missing)
	}
}

func TestAnAuthProviderStartsAsADraftAndIsEnabledOnceNothingIsMissing(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(providerBaseURL))
	admin := testkit.InstanceAdminSession(t, srv)
	slug := providerSlug()
	bare := management.AuthProviderCreate{Slug: slug, Kind: new(management.AuthProviderKindOidc), DisplayName: "Corporate SSO"}
	all := []string{"issuer", "client_id", "client_secret", "domains"}

	asked := bare
	asked.Enabled = ptr(true)
	refused := do(admin.CreateAuthProviderWithResponse(t.Context(), asked))
	assertIncomplete(t, "creating it enabled", refused.StatusCode(), refused.Body, http.StatusUnprocessableEntity, all...)

	p := createProvider(t, admin, bare)
	if p.Enabled || p.EnabledAt != nil || p.Complete || !slices.Equal(p.Missing, all) || p.Domains == nil || len(p.Domains) != 0 ||
		p.Issuer != nil || p.ClientId != nil || p.ClientSecretSet == nil || *p.ClientSecretSet {
		t.Errorf("draft = %+v", p)
	}
	if p.RedirectUri == nil || *p.RedirectUri != providerBaseURL+"/sso/"+slug+"/callback" {
		t.Errorf("a draft's redirect_uri = %v, want the one to register", p.RedirectUri)
	}
	if p.Icon != management.AuthProviderIconKey || p.Preset != nil || p.MemberCount != 0 || p.LastSignInAt != nil {
		t.Errorf("icon %s, preset %v, %d members, last sign-in %v", p.Icon, p.Preset, p.MemberCount, p.LastSignInAt)
	}
	if slices.Contains(offeredSlugs(t, admin), slug) {
		t.Error("the sign-in page offers a draft")
	}
	enable := do(admin.EnableAuthProviderWithResponse(t.Context(), slug))
	assertIncomplete(t, "enabling it", enable.StatusCode(), enable.Body, http.StatusConflict, all...)
	test := do(admin.TestAuthProviderWithResponse(t.Context(), slug))
	assertIncomplete(t, "testing it", test.StatusCode(), test.Body, http.StatusConflict, all...)
	_, _, after := providerEntry(t, srv, "auth_provider.created", p)
	if after["icon"] != "key" || after["complete"] != false || after["enabled_at"] != nil || after["client_secret"] != nil || after["issuer"] != nil {
		t.Errorf("auth_provider.created records %v", after)
	}

	clientSecret := "client-secret-" + rand.Text()
	testkit.RecordSecret(clientSecret)
	res := patchProvider(t, admin, slug, 1, management.AuthProviderPatch{
		Issuer: ptr("https://idp.example.com"), ClientId: ptr("flagnetic"), ClientSecret: &clientSecret,
	})
	if res.JSON200 == nil || res.JSON200.Complete || !slices.Equal(res.JSON200.Missing, []string{"domains"}) || !*res.JSON200.ClientSecretSet {
		t.Fatalf("the connection = %d: %s", res.StatusCode(), res.Body)
	}
	enable = do(admin.EnableAuthProviderWithResponse(t.Context(), slug))
	assertIncomplete(t, "enabling it without domains", enable.StatusCode(), enable.Body, http.StatusConflict, "domains")
	res = patchProvider(t, admin, slug, 2, management.AuthProviderPatch{
		Domains: &[]string{"Example.com", "*.Example.com"}, Icon: new(management.AuthProviderIconKeycloak),
	})
	if res.JSON200 == nil || !res.JSON200.Complete || res.JSON200.Missing == nil || len(res.JSON200.Missing) != 0 || res.JSON200.Enabled ||
		!slices.Equal(res.JSON200.Domains, []string{"example.com", "*.example.com"}) {
		t.Fatalf("the domains = %d: %s", res.StatusCode(), res.Body)
	}

	enable = do(admin.EnableAuthProviderWithResponse(t.Context(), slug))
	if enable.JSON200 == nil || !enable.JSON200.Enabled || enable.JSON200.EnabledAt == nil || !enable.JSON200.EnabledAt.Equal(enable.JSON200.UpdatedAt) {
		t.Fatalf("enabling it complete = %d: %s", enable.StatusCode(), enable.Body)
	}
	_, before, after := providerEntry(t, srv, "auth_provider.enabled", p)
	if before["enabled_at"] != nil || after["enabled_at"] == nil || after["icon"] != "keycloak" || after["complete"] != true {
		t.Errorf("auth_provider.enabled records %v, then %v", before, after)
	}
	methods := do(admin.GetAuthMethodsWithResponse(t.Context(), nil))
	i := slices.IndexFunc(methods.JSON200.Providers, func(m management.AuthMethodProvider) bool { return m.Slug == slug })
	if i < 0 || methods.JSON200.Providers[i].Icon != management.AuthProviderIconKeycloak {
		t.Errorf("the sign-in page offers %+v, want the provider with its icon", methods.JSON200.Providers)
	}

	renamed := patchProvider(t, admin, slug, 4, management.AuthProviderPatch{DisplayName: ptr("Renamed")})
	if renamed.JSON200 == nil || renamed.JSON200.EnabledAt == nil || !renamed.JSON200.EnabledAt.Equal(*enable.JSON200.EnabledAt) {
		t.Errorf("an edit moved when it was enabled: %d %s", renamed.StatusCode(), renamed.Body)
	}
	if off := do(admin.DisableAuthProviderWithResponse(t.Context(), slug)); off.JSON200 == nil || off.JSON200.EnabledAt != nil || !off.JSON200.Complete {
		t.Errorf("disabled = %d: %s", off.StatusCode(), off.Body)
	}
}

func TestADraftSAMLProviderHasWhatIsRegisteredBeforeItsMetadata(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(providerBaseURL))
	admin := testkit.InstanceAdminSession(t, srv)
	idp := testkit.StartForgingSAMLIDP(t)
	slug := providerSlug()
	p := createProvider(t, admin, management.AuthProviderCreate{Slug: slug, Kind: new(management.AuthProviderKindSaml), DisplayName: "Corporate SAML"})
	if p.Enabled || !slices.Equal(p.Missing, []string{"idp_metadata", "domains"}) || p.Icon != management.AuthProviderIconShield {
		t.Errorf("draft = %+v", p)
	}
	if p.AcsUrl == nil || p.EntityId == nil || p.SpCertificates == nil || len(*p.SpCertificates) != 1 {
		t.Errorf("a draft lacks what is registered at the identity provider: %+v", p)
	}
	if p.IdpEntityId != nil || p.IdpSsoUrl != nil || p.IdpCertificates != nil || p.IdpMetadataRefreshedAt != nil || p.IdpMetadataUrl != nil {
		t.Errorf("a draft answers metadata it was not given: %+v", p)
	}
	test := do(admin.TestAuthProviderWithResponse(t.Context(), slug))
	assertIncomplete(t, "testing it", test.StatusCode(), test.Body, http.StatusConflict, "idp_metadata", "domains")
	if rotated := do(admin.RotateAuthProviderCertificateWithResponse(t.Context(), slug)); rotated.JSON200 == nil || rotated.JSON200.Enabled {
		t.Errorf("rotating a draft's certificate = %d: %s", rotated.StatusCode(), rotated.Body)
	}

	res := patchProvider(t, admin, slug, 2, management.AuthProviderPatch{IdpMetadataUrl: &idp.MetadataURL, Domains: &[]string{"example.com"}})
	if res.JSON200 == nil || !res.JSON200.Complete || res.JSON200.IdpEntityId == nil || res.JSON200.IdpMetadataRefreshedAt == nil {
		t.Fatalf("giving the metadata = %d: %s", res.StatusCode(), res.Body)
	}
	if on := do(admin.EnableAuthProviderWithResponse(t.Context(), slug)); on.JSON200 == nil || !on.JSON200.Enabled {
		t.Errorf("enabling it complete = %d: %s", on.StatusCode(), on.Body)
	}
}

func TestAPresetFixesWhatItKnowsOfTheProvider(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(providerBaseURL), testkit.WithProviderFeatures())
	admin := testkit.InstanceAdminSession(t, srv)
	slug := providerSlug()
	google := management.AuthProviderCreate{Slug: slug, Preset: new(management.AuthProviderPresetGoogle), DisplayName: "Google"}
	for pointer, change := range map[string]func(*management.AuthProviderCreate){
		"/kind":   func(b *management.AuthProviderCreate) { b.Kind = new(management.AuthProviderKindSaml) },
		"/issuer": func(b *management.AuthProviderCreate) { b.Issuer = ptr("https://accounts.google.com") },
		"/scopes": func(b *management.AuthProviderCreate) { b.Scopes = &[]string{"openid"} },
		"/claims": func(b *management.AuthProviderCreate) {
			b.Claims = &management.AuthProviderClaimsPatch{}
		},
	} {
		body := google
		change(&body)
		res := do(admin.CreateAuthProviderWithResponse(t.Context(), body))
		p := assertProblem(t, pointer, res.StatusCode(), res.Body, http.StatusUnprocessableEntity, "preset_fixed")
		if p.Errors == nil || len(*p.Errors) != 1 || (*p.Errors)[0].Pointer != pointer {
			t.Errorf("violations = %s, want one at %s", raw(p.Errors), pointer)
		}
	}

	p := createProvider(t, admin, google)
	if p.Preset == nil || *p.Preset != management.AuthProviderPresetGoogle || p.Kind != management.AuthProviderKindOidc || p.Icon != management.AuthProviderIconGoogle ||
		p.Issuer == nil || *p.Issuer != "https://accounts.google.com" || !slices.Equal(p.Missing, []string{"client_id", "client_secret", "domains"}) {
		t.Errorf("created from the preset = %+v", p)
	}
	if _, _, after := providerEntry(t, srv, "auth_provider.created", p); after["preset"] != "google" || after["icon"] != "google" {
		t.Errorf("auth_provider.created records %v", after)
	}
	edit := patchProvider(t, admin, slug, 1, management.AuthProviderPatch{Issuer: ptr("https://idp.example.com")})
	assertProblem(t, "editing the issuer", edit.StatusCode(), edit.Body, http.StatusUnprocessableEntity, "preset_fixed")

	clientSecret := "client-secret-" + rand.Text()
	testkit.RecordSecret(clientSecret)
	done := patchProvider(t, admin, slug, 1, management.AuthProviderPatch{ClientId: ptr("flagnetic"), ClientSecret: &clientSecret, Domains: &[]string{"example.com"}})
	if done.JSON200 == nil || !done.JSON200.Complete || done.JSON200.Preset == nil {
		t.Errorf("completing it = %d: %s", done.StatusCode(), done.Body)
	}
}

func TestAnOAuth2PresetAsksOnlyForTheClientAndWhoMaySignIn(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(providerBaseURL), testkit.WithProviderFeatures())
	admin := testkit.InstanceAdminSession(t, srv)
	for preset, userInfo := range map[management.AuthProviderPreset]string{
		management.AuthProviderPresetGithub: "https://api.github.com/user", management.AuthProviderPresetYandex: "https://login.yandex.ru/info",
	} {
		t.Run(string(preset), func(t *testing.T) {
			slug := providerSlug()
			body := management.AuthProviderCreate{Slug: slug, Preset: &preset, DisplayName: "Corporate"}
			named := body
			named.UserinfoUrl = &userInfo
			refused := do(admin.CreateAuthProviderWithResponse(t.Context(), named))
			assertProblem(t, "creating with the preset's own address", refused.StatusCode(), refused.Body, http.StatusUnprocessableEntity, "preset_fixed")

			p := createProvider(t, admin, body)
			if p.Preset == nil || *p.Preset != preset || p.Kind != management.AuthProviderKindOauth2 || string(p.Icon) != string(preset) ||
				p.UserinfoUrl == nil || *p.UserinfoUrl != userInfo || !slices.Equal(p.Missing, []string{"client_id", "client_secret", "domains"}) {
				t.Errorf("created from the preset = %s", raw(p))
			}
			for pointer, patch := range map[string]management.AuthProviderPatch{
				"/authorization_url": {AuthorizationUrl: p.AuthorizationUrl}, "/token_url": {TokenUrl: p.TokenUrl},
				"/userinfo_url": {UserinfoUrl: p.UserinfoUrl}, "/scopes": {Scopes: p.Scopes},
				"/claims": {Claims: &management.AuthProviderClaimsPatch{Email: ptr("email")}},
			} {
				res := patchProvider(t, admin, slug, 1, patch)
				problem := assertProblem(t, "editing "+pointer, res.StatusCode(), res.Body, http.StatusUnprocessableEntity, "preset_fixed")
				if problem.Errors == nil || len(*problem.Errors) != 1 || (*problem.Errors)[0].Pointer != pointer {
					t.Errorf("violations = %s, want one at %s", raw(problem.Errors), pointer)
				}
			}

			clientSecret := "client-secret-" + rand.Text()
			testkit.RecordSecret(clientSecret)
			done := patchProvider(t, admin, slug, 1, management.AuthProviderPatch{
				ClientId: ptr("flagnetic"), ClientSecret: &clientSecret, Domains: &[]string{"example.com"}, RequireVerifiedEmail: ptr(false),
				Icon: new(management.AuthProviderIconBuilding),
			})
			if done.JSON200 == nil || !done.JSON200.Complete || *done.JSON200.Preset != preset || *done.JSON200.UserinfoUrl != userInfo {
				t.Errorf("completing it = %d: %s", done.StatusCode(), done.Body)
			}
		})
	}
}
