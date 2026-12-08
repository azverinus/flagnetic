package identity

import (
	"slices"

	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
)

// Feature is the experimental feature an auth provider belongs to: until an
// instance admin switches it on, its providers sign nobody in. Empty for a
// provider that belongs to none.
type Feature string

// The experimental features providers belong to: one for each preset, and one
// for the OAuth2 providers without a preset.
const (
	FeatureGitHub Feature = "github"
	FeatureGoogle Feature = "google"
	FeatureYandex Feature = "yandex"
	FeatureOAuth2 Feature = "oauth2"
)

// FeaturesOn are the experimental features the instance switched on.
type FeaturesOn []Feature

// Feature returns the experimental feature p belongs to, its preset's or,
// without one, that of OAuth2 providers. An OIDC provider without a preset and
// a SAML one belong to none, whoever their identity provider is: "".
func (p Provider) Feature() Feature {
	switch p.Preset {
	case PresetGitHub:
		return FeatureGitHub
	case PresetGoogle:
		return FeatureGoogle
	case PresetYandex:
		return FeatureYandex
	}
	if p.Kind == KindOAuth2 {
		return FeatureOAuth2
	}
	return ""
}

// Works reports whether p signs people in: it is enabled, and its experimental
// feature, if it belongs to one, is among on. This is the one place that
// decides it: whoever asks whether a provider is enabled, to let somebody
// through it or to count it as a way in, asks this. Enabled alone is only what
// an instance admin chose for p, which outlives its feature being off.
func (p Provider) Works(on FeaturesOn) bool { return p.Enabled && p.featureOn(on) }

// Takes reports whether p takes an attempt with this intent with the features
// on on. A test is how an instance admin tries a provider before enabling it,
// so it asks for the feature alone; everything else needs p to work.
func (p Provider) Takes(intent Intent, on FeaturesOn) bool {
	return p.Works(on) || (intent == IntentTest && p.featureOn(on))
}

func (p Provider) featureOn(on FeaturesOn) bool {
	f := p.Feature()
	return f == "" || slices.Contains(on, f)
}

var errExperimentalFeatureDisabled = apperrors.Forbidden("experimental_feature_disabled",
	"auth providers like this one are an experimental feature the instance has not switched on; an instance admin can")

// FeatureRefusal returns why setting p up is refused:
// experimental_feature_disabled naming its feature while that is not among on,
// nil otherwise.
func (p Provider) FeatureRefusal(on FeaturesOn) error {
	if p.featureOn(on) {
		return nil
	}
	return errExperimentalFeatureDisabled.WithExtension("feature", string(p.Feature()))
}
