package identity

import (
	"slices"

	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
)

// Preset is a well-known identity provider whose connection the instance
// knows: it sets the provider's kind and fixes the fields that are the same
// for everyone. It is chosen at creation and never changes; empty for a
// provider configured by hand.
type Preset string

// PresetGoogle is Google, an OIDC provider.
const PresetGoogle Preset = "google"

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
	kind   Kind
	icon   Icon
	issuer string
	scopes []string
	claims Claims
	// workspaceOnly links an active member by email, and provisions, only for an
	// account whose hosted domain is one of the provider's domains.
	workspaceOnly bool
}

var presets = map[Preset]presetRules{
	PresetGoogle: {
		kind: KindOIDC, icon: IconGoogle, issuer: googleIssuer, scopes: defaultScopes, claims: defaultClaims,
		workspaceOnly: true,
	},
}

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
	if in.OIDC.Issuer != nil {
		given = append(given, "issuer")
	}
	if in.OIDC.Scopes != nil {
		given = append(given, "scopes")
	}
	if in.OIDC.Claims != nil {
		given = append(given, "claims")
	}
	if err := presetFixed(in.Preset, given...); err != nil {
		return in, err
	}
	in.Kind = rules.kind
	in.OIDC.Issuer, in.OIDC.Scopes, in.OIDC.Claims = &rules.issuer, slices.Clone(rules.scopes), &rules.claims
	return in, nil
}

// checkPresetChange refuses a change that names a field p's preset fixes.
func (p Provider) checkPresetChange(change ProviderChange) error {
	if p.Preset == "" {
		return nil
	}
	var given []string
	if change.Issuer != nil {
		given = append(given, "issuer")
	}
	if change.Scopes != nil {
		given = append(given, "scopes")
	}
	if change.Claims != nil {
		given = append(given, "claims")
	}
	return presetFixed(p.Preset, given...)
}

func checkPreset(v *violations, preset Preset) {
	if _, ok := presets[preset]; !ok && preset != "" {
		v.add("/preset", "unsupported_preset", "the preset must be google", map[string]any{"allowed": []string{string(PresetGoogle)}})
	}
}

func checkIcon(v *violations, icon Icon) {
	if !slices.Contains(icons, icon) {
		v.add("/icon", "unknown_icon", "the icon is one of the bundled ones", map[string]any{"allowed": icons})
	}
}
