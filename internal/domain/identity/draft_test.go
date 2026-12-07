package identity_test

import (
	"errors"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/identity"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

var draftedAt = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

// draft returns the provider created from in, which may lack its connection.
func draft(t *testing.T, in identity.ProviderInput) identity.Provider {
	t.Helper()
	in, err := identity.CheckProviderInput(in)
	if err != nil {
		t.Fatal(err)
	}
	if in.Kind == identity.KindSAML {
		var idp identity.IDPMetadata
		if in.SAML.HasMetadata() {
			idp = identity.IDPMetadata{EntityID: "https://idp.example.com", SSOURL: "https://idp.example.com/sso", Certificates: []string{"pem"}}
		}
		return identity.NewSAML(identity.ProviderID{}, in, idp, identity.SPKey{CertificatePEM: "cert", SealedKey: "sealed"}, draftedAt)
	}
	sealed := ""
	if in.OIDC.ClientSecret != nil || in.OAuth2.ClientSecret != nil {
		sealed = "sealed"
	}
	return identity.New(identity.ProviderID{}, in, sealed, draftedAt)
}

// incomplete returns the kind of the provider_incomplete refusal err is, and
// the fields it names.
func incomplete(t *testing.T, err error) (apperrors.Kind, []string) {
	t.Helper()
	var e *apperrors.Error
	if !errors.As(err, &e) || e.Code != "provider_incomplete" {
		t.Fatalf("error = %v, want provider_incomplete", err)
	}
	return e.Kind, e.Extensions["missing"].([]string)
}

func TestAProviderIsADraftUntilNothingIsMissing(t *testing.T) {
	bare := func(kind identity.Kind, preset identity.Preset) identity.ProviderInput {
		return identity.ProviderInput{Slug: "corp", Kind: kind, Preset: preset, DisplayName: "Corporate SSO"}
	}
	withoutSecret := validInput()
	withoutSecret.Enabled, withoutSecret.OIDC.ClientSecret = nil, nil
	withoutDomains := samlInput()
	withoutDomains.Enabled, withoutDomains.Domains = nil, nil
	for name, tc := range map[string]struct {
		in      identity.ProviderInput
		missing []string
	}{
		"OIDC, nothing given":          {bare(identity.KindOIDC, ""), []string{"issuer", "client_id", "client_secret", "domains"}},
		"SAML, nothing given":          {bare(identity.KindSAML, ""), []string{"idp_metadata", "domains"}},
		"Google, nothing given":        {bare("", identity.PresetGoogle), []string{"client_id", "client_secret", "domains"}},
		"OIDC without a client secret": {withoutSecret, []string{"client_secret"}},
		"SAML without domains":         {withoutDomains, []string{"domains"}},
	} {
		t.Run(name, func(t *testing.T) {
			p := draft(t, tc.in)
			if p.Enabled || p.EnabledAt != nil || p.Complete() || !slices.Equal(p.Missing(), tc.missing) {
				t.Errorf("created enabled %v, complete %v, missing %v; want a disabled draft missing %v", p.Enabled, p.Complete(), p.Missing(), tc.missing)
			}
			_, _, err := p.Enable(draftedAt)
			if kind, missing := incomplete(t, err); kind != apperrors.KindConflict || !slices.Equal(missing, tc.missing) {
				t.Errorf("enabling it = %v %v, want a conflict naming %v", kind, missing, tc.missing)
			}
			in := tc.in
			in.Enabled = new(true)
			if kind, missing := incomplete(t, errOf(identity.CheckProviderInput(in))); kind != apperrors.KindInvalid || !slices.Equal(missing, tc.missing) {
				t.Errorf("creating it enabled = %v %v, want it invalid naming %v", kind, missing, tc.missing)
			}
			in.Enabled = new(false)
			if _, err := identity.CheckProviderInput(in); err != nil {
				t.Errorf("creating it disabled = %v", err)
			}
		})
	}
}

func TestACompleteProviderIsCreatedEnabledUnlessAskedNotTo(t *testing.T) {
	for name, tc := range map[string]struct {
		enabled *bool
		want    bool
	}{"not said": {nil, true}, "enabled": {new(true), true}, "disabled": {new(false), false}} {
		in := validInput()
		in.Enabled = tc.enabled
		p := draft(t, in)
		if p.Enabled != tc.want || (p.EnabledAt != nil) != tc.want || !p.Complete() || len(p.Missing()) != 0 || p.Missing() == nil {
			t.Errorf("%s: enabled %v at %v, missing %v", name, p.Enabled, p.EnabledAt, p.Missing())
		}
	}
}

func TestADraftIsFilledStepByStep(t *testing.T) {
	p := draft(t, identity.ProviderInput{Slug: "corp", Kind: identity.KindOIDC, DisplayName: "Corporate SSO"})
	for _, step := range []struct {
		change  identity.ProviderChange
		missing []string
	}{
		{identity.ProviderChange{DisplayName: new("Renamed")}, []string{"issuer", "client_id", "client_secret", "domains"}},
		{identity.ProviderChange{Issuer: new("https://idp.example.com")}, []string{"client_id", "client_secret", "domains"}},
		{identity.ProviderChange{ClientID: new("flagnetic")}, []string{"client_secret", "domains"}},
		{identity.ProviderChange{Domains: &[]string{"*.acme.ru"}}, []string{"client_secret"}},
	} {
		next, err := p.CheckChange(step.change)
		if err != nil {
			t.Fatalf("a step with %v left to fill: %v", step.missing, err)
		}
		if !slices.Equal(next.Missing(), step.missing) {
			t.Errorf("missing %v, want %v", next.Missing(), step.missing)
		}
		p = next
	}
	for field, change := range map[string]identity.ProviderChange{
		"/issuer": {Issuer: new(" ")}, "/client_id": {ClientID: new("")}, "/domains": {Domains: &[]string{}},
		"/client_secret": {ClientSecret: new(secret.New(""))},
	} {
		if code, pointers := problemOf(t, errOf(p.CheckChange(change))); code != "invalid_auth_provider" || !slices.Equal(pointers, []string{field}) {
			t.Errorf("blanking %s = %s at %v", field, code, pointers)
		}
	}
}

// A secret stored before the draft names an issuer or a client was given for
// neither, so it is not presented to the ones named later unless it is sent
// with them.
func TestADraftsStoredSecretIsNotKeptForAnIssuerOrClientNamedLater(t *testing.T) {
	p := draft(t, identity.ProviderInput{
		Slug: "corp", Kind: identity.KindOIDC, DisplayName: "Corporate SSO", OIDC: identity.OIDCInput{ClientSecret: new(secret.New("given"))},
	})
	for name, change := range map[string]identity.ProviderChange{
		"issuer": {Issuer: new("https://idp.example.com")}, "client ID": {ClientID: new("flagnetic")},
	} {
		if code, pointers := problemOf(t, errOf(p.CheckChange(change))); code != "invalid_auth_provider" || !slices.Equal(pointers, []string{"/client_secret"}) {
			t.Errorf("naming the %s = %s at %v, want the secret asked for again", name, code, pointers)
		}
		change.ClientSecret = new(secret.New("again"))
		if _, err := p.CheckChange(change); err != nil {
			t.Errorf("naming the %s with the secret = %v", name, err)
		}
	}
}

func TestADraftSAMLProviderTakesItsMetadataLater(t *testing.T) {
	p := draft(t, identity.ProviderInput{Slug: "corp", Kind: identity.KindSAML, DisplayName: "Corporate SAML", Domains: []string{"example.com"}})
	if !p.SAML.RefreshedAt.IsZero() {
		t.Errorf("metadata never read was read at %v", p.SAML.RefreshedAt)
	}
	p, err := p.CheckChange(identity.ProviderChange{SignRequests: new(false)})
	if err != nil || !slices.Equal(p.Missing(), []string{"idp_metadata"}) {
		t.Fatalf("an edit naming no metadata = %v, missing %v", err, p.Missing())
	}
	if p, err = p.CheckChange(identity.ProviderChange{IDPMetadataXML: new("<EntityDescriptor/>")}); err != nil {
		t.Fatal(err)
	}
	p = p.WithIDPMetadata(identity.IDPMetadata{EntityID: "https://idp.example.com", SSOURL: "https://idp.example.com/sso", Certificates: []string{"pem"}}, draftedAt)
	on, changed, err := p.Enable(draftedAt.Add(time.Hour))
	if err != nil || !changed || !on.Enabled || on.EnabledAt == nil || !on.EnabledAt.Equal(draftedAt.Add(time.Hour)) {
		t.Errorf("enabling the filled draft = %+v, %v, %v", on, changed, err)
	}
	if off, _ := on.Disable(draftedAt.Add(2 * time.Hour)); off.EnabledAt != nil {
		t.Errorf("a disabled provider was enabled at %v", off.EnabledAt)
	}
}

func TestOnlyWhatATestAsksOfTheIdentityProviderKeepsItFromRunning(t *testing.T) {
	oidc := draft(t, identity.ProviderInput{Slug: "corp", Kind: identity.KindOIDC, DisplayName: "Corporate SSO"})
	if kind, missing := incomplete(t, oidc.CheckTestable()); kind != apperrors.KindConflict || !slices.Equal(missing, oidc.Missing()) {
		t.Errorf("testing without an issuer = %v %v", kind, missing)
	}
	saml := draft(t, identity.ProviderInput{Slug: "corp", Kind: identity.KindSAML, DisplayName: "Corporate SAML"})
	if err := saml.CheckTestable(); err == nil {
		t.Error("testing without metadata was allowed")
	}
	google := draft(t, identity.ProviderInput{Slug: "corp", Preset: identity.PresetGoogle, DisplayName: "Google"})
	if err := google.CheckTestable(); err != nil {
		t.Errorf("testing a draft whose issuer is known = %v", err)
	}
}

func TestAPresetSetsTheKindAndFixesItsFields(t *testing.T) {
	google := identity.ProviderInput{Slug: "google", Preset: identity.PresetGoogle, DisplayName: "Google"}
	p := draft(t, google)
	if p.Kind != identity.KindOIDC || p.Preset != identity.PresetGoogle || p.OIDC.Issuer != "https://accounts.google.com" ||
		!slices.Equal(p.OIDC.Scopes, []string{"openid", "email", "profile"}) || p.OIDC.Claims != (identity.Claims{Email: "email", Name: "name", Groups: "groups"}) {
		t.Errorf("created from the preset = %+v %+v", p, p.OIDC)
	}
	same := google
	same.Kind = identity.KindOIDC
	if _, err := identity.CheckProviderInput(same); err != nil {
		t.Errorf("naming the preset's own kind = %v", err)
	}

	given := google
	given.Kind = identity.KindSAML
	given.OIDC = identity.OIDCInput{Issuer: new("https://accounts.google.com"), Scopes: []string{"openid"}, Claims: &identity.Claims{}}
	want := []string{"/kind", "/issuer", "/scopes", "/claims"}
	if code, pointers := problemOf(t, errOf(identity.CheckProviderInput(given))); code != "preset_fixed" || !slices.Equal(pointers, want) {
		t.Errorf("creating with fixed fields = %s at %v, want preset_fixed at %v", code, pointers, want)
	}
	if code, pointers := problemOf(t, errOf(p.CheckChange(identity.ProviderChange{
		Issuer: new("https://accounts.google.com"), Scopes: &[]string{"openid"}, Claims: &identity.ClaimsChange{Name: new("nick")},
	}))); code != "preset_fixed" || !slices.Equal(pointers, want[1:]) {
		t.Errorf("editing fixed fields = %s at %v, want preset_fixed at %v", code, pointers, want[1:])
	}
	if _, err := p.CheckChange(identity.ProviderChange{
		ClientID: new("flagnetic"), ClientSecret: new(secret.New("given")), RequireVerifiedEmail: new(false), Icon: new(identity.IconBuilding),
	}); err != nil {
		t.Errorf("editing what the preset leaves open = %v", err)
	}

	unknown := google
	unknown.Preset = "gitlab"
	if vs := violationsOf(t, errOf(identity.CheckProviderInput(unknown))); len(vs) != 1 || vs[0].Pointer != "/preset" || vs[0].Code != "unsupported_preset" {
		t.Errorf("an unknown preset = %+v", vs)
	}
}

func TestAnOAuth2PresetFixesTheAddressesScopesAndFields(t *testing.T) {
	for preset, want := range map[identity.Preset]struct {
		icon   identity.Icon
		oauth2 identity.OAuth2
	}{
		identity.PresetGitHub: {identity.IconGitHub, identity.OAuth2{
			AuthorizationURL: "https://github.com/login/oauth/authorize", TokenURL: "https://github.com/login/oauth/access_token",
			UserInfoURL: "https://api.github.com/user", Scopes: []string{"read:user", "user:email", "read:org"},
			Claims: identity.Claims{Subject: "id", Email: "email", EmailVerified: "verified", Name: "name", Groups: "groups"},
		}},
		identity.PresetYandex: {identity.IconYandex, identity.OAuth2{
			AuthorizationURL: "https://oauth.yandex.ru/authorize", TokenURL: "https://oauth.yandex.ru/token",
			UserInfoURL: "https://login.yandex.ru/info", Scopes: []string{"login:email", "login:info"},
			Claims: identity.Claims{Subject: "id", Email: "default_email", EmailVerified: "email_verified", Name: "real_name", Groups: "groups"},
		}},
	} {
		t.Run(string(preset), func(t *testing.T) {
			bare := identity.ProviderInput{Slug: "corp", Preset: preset, DisplayName: "Corporate"}
			p := draft(t, bare)
			if p.Kind != identity.KindOAuth2 || p.Preset != preset || p.Icon != want.icon || !reflect.DeepEqual(*p.OAuth2, want.oauth2) {
				t.Errorf("created from the preset = %+v %+v", p, p.OAuth2)
			}
			if missing := []string{"client_id", "client_secret", "domains"}; !slices.Equal(p.Missing(), missing) {
				t.Errorf("missing %v, want %v", p.Missing(), missing)
			}

			given := bare
			given.Kind = identity.KindOIDC
			given.OAuth2 = identity.OAuth2Input{
				AuthorizationURL: &want.oauth2.AuthorizationURL, TokenURL: &want.oauth2.TokenURL, UserInfoURL: &want.oauth2.UserInfoURL,
				Scopes: want.oauth2.Scopes, Claims: &want.oauth2.Claims,
			}
			fixed := []string{"/kind", "/authorization_url", "/token_url", "/userinfo_url", "/scopes", "/claims"}
			if code, pointers := problemOf(t, errOf(identity.CheckProviderInput(given))); code != "preset_fixed" || !slices.Equal(pointers, fixed) {
				t.Errorf("creating with fixed fields = %s at %v, want preset_fixed at %v", code, pointers, fixed)
			}
			if code, pointers := problemOf(t, errOf(p.CheckChange(identity.ProviderChange{
				AuthorizationURL: &want.oauth2.AuthorizationURL, TokenURL: &want.oauth2.TokenURL, UserInfoURL: &want.oauth2.UserInfoURL,
				Scopes: &want.oauth2.Scopes, Claims: &identity.ClaimsChange{Subject: new("login")},
			}))); code != "preset_fixed" || !slices.Equal(pointers, fixed[1:]) {
				t.Errorf("editing fixed fields = %s at %v, want preset_fixed at %v", code, pointers, fixed[1:])
			}
			if _, err := p.CheckChange(identity.ProviderChange{
				ClientID: new("flagnetic"), ClientSecret: new(secret.New("given")), Domains: &[]string{"example.com"},
				RequireVerifiedEmail: new(false), LinkByEmail: new(true), AutoProvision: new(true), RequiredGroups: &[]string{"acme"},
				Icon: new(identity.IconBuilding),
			}); err != nil {
				t.Errorf("editing what the preset leaves open = %v", err)
			}
		})
	}
}

func TestAnIconIsOneOfTheBundledSetAndDefaultsToThePresetsOrTheKinds(t *testing.T) {
	saml := samlInput()
	google := identity.ProviderInput{Slug: "google", Preset: identity.PresetGoogle, DisplayName: "Google"}
	chosen := validInput()
	chosen.Icon = new(identity.IconKeycloak)
	for want, in := range map[identity.Icon]identity.ProviderInput{
		identity.IconKey: validInput(), identity.IconShield: saml, identity.IconGoogle: google, identity.IconKeycloak: chosen,
	} {
		if got := draft(t, in).Icon; got != want {
			t.Errorf("icon = %q, want %q", got, want)
		}
	}
	for _, icon := range []identity.Icon{"github", "google", "yandex", "gitlab", "microsoft", "okta", "keycloak", "authentik", "key", "shield", "building"} {
		in := validInput()
		in.Icon = &icon
		if _, err := identity.CheckProviderInput(in); err != nil {
			t.Errorf("icon %s = %v", icon, err)
		}
	}
	bad, empty := validInput(), validInput()
	bad.Icon, empty.Icon = new(identity.Icon("star")), new(identity.Icon(""))
	p := draft(t, validInput())
	for name, err := range map[string]error{
		"creating":             errOf(identity.CheckProviderInput(bad)),
		"creating with none":   errOf(identity.CheckProviderInput(empty)),
		"editing to have none": errOf(p.CheckChange(identity.ProviderChange{Icon: new(identity.Icon(""))})),
	} {
		if vs := violationsOf(t, err); len(vs) != 1 || vs[0].Pointer != "/icon" || vs[0].Code != "unknown_icon" {
			t.Errorf("%s with an unknown icon = %+v", name, vs)
		}
	}
	changed, err := p.CheckChange(identity.ProviderChange{Icon: new(identity.IconOkta)})
	if err != nil || changed.Icon != identity.IconOkta || changed.Same(p) {
		t.Errorf("another icon = %q, %v, same %v", changed.Icon, err, changed.Same(p))
	}
}
