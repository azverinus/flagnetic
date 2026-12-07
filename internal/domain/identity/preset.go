package identity

import (
	"maps"
	"slices"

	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
)

// Preset is a well-known identity provider whose connection the instance
// knows: it sets the provider's kind and fixes the fields that are the same
// for everyone. It is chosen at creation and never changes; empty for a
// provider configured by hand.
type Preset string

// The presets.
const (
	// PresetGitHub is GitHub, an OAuth2 provider.
	PresetGitHub Preset = "github"
	// PresetGoogle is Google, an OIDC provider.
	PresetGoogle Preset = "google"
	// PresetYandex is Yandex ID, an OAuth2 provider.
	PresetYandex Preset = "yandex"
)

// Icon is the mark of a provider's sign-in button, one of a set the console
// bundles: nothing uploaded is shown on the public sign-in page.
type Icon string

// The bundled icons: brands, then neutral marks.
const (
	IconGitHub    Icon = "github"
	IconGoogle    Icon = "google"
	IconYandex    Icon = "yandex"
	IconGitLab    Icon = "gitlab"
	IconMicrosoft Icon = "microsoft"
	IconOkta      Icon = "okta"
	IconKeycloak  Icon = "keycloak"
	IconAuthentik Icon = "authentik"
	IconKey       Icon = "key"
	IconShield    Icon = "shield"
	IconBuilding  Icon = "building"
)

var icons = []Icon{
	IconGitHub, IconGoogle, IconYandex, IconGitLab, IconMicrosoft, IconOkta, IconKeycloak, IconAuthentik,
	IconKey, IconShield, IconBuilding,
}

// presetRules are what a preset decides of its providers.
type presetRules struct {
	kind Kind
	icon Icon
	// issuer is an OIDC preset's, the three addresses an OAuth2 one's.
	issuer                                  string
	authorizationURL, tokenURL, userInfoURL string
	scopes                                  []string
	claims                                  Claims
	// workspaceOnly links an active member by email, and provisions, only for an
	// account whose hosted domain is one of the provider's domains.
	workspaceOnly bool
	// addresses is how the email is chosen of the addresses an account has.
	addresses addressRule
	// freshSignIn is what an OAuth2 preset sends with the authorization request
	// to have the person asked again who they are. Neither provider documents a
	// way to have the password asked for: the person chooses or confirms the
	// account, the most they offer.
	freshSignIn map[string]string
}

var presets = map[Preset]presetRules{
	PresetGitHub: { //nolint:gosec // public addresses, not a credential
		kind: KindOAuth2, icon: IconGitHub, authorizationURL: "https://github.com/login/oauth/authorize",
		tokenURL: "https://github.com/login/oauth/access_token", userInfoURL: "https://api.github.com/user",
		scopes:    []string{"read:user", "user:email", "read:org"},
		claims:    Claims{Subject: "id", Email: "email", EmailVerified: "verified", Name: "name", Groups: "groups"},
		addresses: verifiedAddress, freshSignIn: map[string]string{"prompt": "select_account"},
	},
	PresetGoogle: {
		kind: KindOIDC, icon: IconGoogle, issuer: googleIssuer, scopes: defaultScopes, claims: defaultClaims,
		workspaceOnly: true,
	},
	PresetYandex: { //nolint:gosec // public addresses, not a credential
		kind: KindOAuth2, icon: IconYandex, authorizationURL: "https://oauth.yandex.ru/authorize",
		tokenURL: "https://oauth.yandex.ru/token", userInfoURL: "https://login.yandex.ru/info",
		scopes: []string{"login:email", "login:info"},
		// Yandex ID says of no address whether it was confirmed: the field named
		// for it is one it does not send.
		claims:    Claims{Subject: "id", Email: "default_email", EmailVerified: "email_verified", Name: "real_name", Groups: "groups"},
		addresses: listedAddress, freshSignIn: map[string]string{"force_confirm": "yes"},
	},
}

// presetNames are the presets there are, in alphabetical order.
var presetNames = slices.Sorted(maps.Keys(presets))

// KindOf returns the kind of a provider created with kind and preset: the
// preset's when no kind is named.
func KindOf(kind Kind, preset Preset) Kind {
	if kind == "" {
		return presets[preset].kind
	}
	return kind
}

// DefaultIcon returns the icon of a provider for which none was chosen: its
// preset's, else the mark of its kind.
func DefaultIcon(kind Kind, preset Preset) Icon {
	if rules, ok := presets[preset]; ok {
		return rules.icon
	}
	if kind == KindSAML {
		return IconShield
	}
	return IconKey
}

// presetFixed refuses the fields of given, as the API calls them, that the
// preset decides; nil when there is none. A value equal to the preset's is
// refused too: accepted, it would read as if it could be another.
func presetFixed(preset Preset, given ...string) error {
	if len(given) == 0 {
		return nil
	}
	detail := "the preset " + string(preset) + " fixes this field; leave it out"
	vs := make([]apperrors.Violation, len(given))
	for i, f := range given {
		vs[i] = apperrors.Violation{Pointer: "/" + f, Code: "preset_fixed", Detail: detail}
	}
	return apperrors.Invalid("preset_fixed", "the provider's preset fixes a field the request names; the violations name each", vs...)
}

// withPreset returns in with what its preset decides filled in, or the refusal
// of a field given that the preset fixes. An unknown preset is left for the
// checks of the fields to name.
func (in ProviderInput) withPreset() (ProviderInput, error) {
	rules, ok := presets[in.Preset]
	if !ok {
		return in, nil
	}
	var given []string
	if in.Kind != "" && in.Kind != rules.kind {
		given = append(given, "kind")
	}
	if rules.kind == KindOAuth2 {
		o := &in.OAuth2
		given = append(given, fixedFields(nil, o.AuthorizationURL, o.TokenURL, o.UserInfoURL, o.Scopes != nil, o.Claims != nil)...)
		o.AuthorizationURL, o.TokenURL, o.UserInfoURL = &rules.authorizationURL, &rules.tokenURL, &rules.userInfoURL
		o.Scopes, o.Claims = slices.Clone(rules.scopes), &rules.claims
	} else {
		o := &in.OIDC
		given = append(given, fixedFields(o.Issuer, nil, nil, nil, o.Scopes != nil, o.Claims != nil)...)
		o.Issuer, o.Scopes, o.Claims = &rules.issuer, slices.Clone(rules.scopes), &rules.claims
	}
	in.Kind = rules.kind
	return in, presetFixed(in.Preset, given...)
}

// fixedFields names the fields given of those a preset fixes besides the kind,
// as the API calls them.
func fixedFields(issuer, authorizationURL, tokenURL, userInfoURL *string, scopes, claims bool) []string {
	var given []string
	for _, f := range []struct {
		name  string
		given bool
	}{
		{fieldIssuer, issuer != nil}, {fieldAuthorizationURL, authorizationURL != nil}, {fieldTokenURL, tokenURL != nil},
		{fieldUserInfoURL, userInfoURL != nil}, {"scopes", scopes}, {"claims", claims},
	} {
		if f.given {
			given = append(given, f.name)
		}
	}
	return given
}

// checkPresetChange refuses a change that names a field p's preset fixes.
func (p Provider) checkPresetChange(change ProviderChange) error {
	if p.Preset == "" {
		return nil
	}
	return presetFixed(p.Preset, fixedFields(change.Issuer, change.AuthorizationURL, change.TokenURL, change.UserInfoURL,
		change.Scopes != nil, change.Claims != nil)...)
}

func checkPreset(v *violations, preset Preset) {
	if _, ok := presets[preset]; !ok && preset != "" {
		v.add("/preset", "unsupported_preset", "the preset must be github, google or yandex", map[string]any{"allowed": presetNames})
	}
}

func checkIcon(v *violations, icon Icon) {
	if !slices.Contains(icons, icon) {
		v.add("/icon", "unknown_icon", "the icon is one of the bundled ones", map[string]any{"allowed": icons})
	}
}
