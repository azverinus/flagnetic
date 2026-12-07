package access

import (
	"slices"

	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
)

// ExperimentalFeature is a way in that is not proven yet: it is off, refused
// and offered to nobody, until an instance admin switches it on.
type ExperimentalFeature string

// The experimental features. Each is switched on its own, so that one proves
// itself, or fails, without the others.
const (
	// FeaturePasskeys is everything about passkeys: signing in with one,
	// confirming a password with one and re-authenticating with one.
	FeaturePasskeys ExperimentalFeature = "passkeys"
	// FeatureGitHub, FeatureGoogle and FeatureYandex are the auth providers of
	// the preset of that name.
	FeatureGitHub ExperimentalFeature = "github"
	FeatureGoogle ExperimentalFeature = "google"
	FeatureYandex ExperimentalFeature = "yandex"
	// FeatureOAuth2 is the OAuth2 providers of no preset.
	FeatureOAuth2 ExperimentalFeature = "oauth2"
)

// experimentalFeatures is every feature, in the order they are listed.
var experimentalFeatures = []ExperimentalFeature{FeaturePasskeys, FeatureGitHub, FeatureGoogle, FeatureYandex, FeatureOAuth2}

// ExperimentalFeatures returns every feature, always in the same order.
func ExperimentalFeatures() []ExperimentalFeature { return slices.Clone(experimentalFeatures) }

// ParseExperimentalFeature returns the feature named name; false when there is
// none.
func ParseExperimentalFeature(name string) (ExperimentalFeature, bool) {
	f := ExperimentalFeature(name)
	return f, slices.Contains(experimentalFeatures, f)
}

// FeaturesOn are the experimental features an instance switched on, in the
// order of ExperimentalFeatures. None is on until it is switched.
type FeaturesOn []ExperimentalFeature

// Has reports whether f is on.
func (on FeaturesOn) Has(f ExperimentalFeature) bool { return slices.Contains(on, f) }

// With returns the features on once f is switched on, or off, and leaves on as
// it is.
func (on FeaturesOn) With(f ExperimentalFeature, enabled bool) FeaturesOn {
	var out FeaturesOn
	for _, known := range experimentalFeatures {
		if (known == f && enabled) || (known != f && on.Has(known)) {
			out = append(out, known)
		}
	}
	return out
}

var errExperimentalFeatureDisabled = apperrors.Forbidden("experimental_feature_disabled",
	"this is an experimental feature the instance has not switched on; an instance admin can")

// Refusal returns why what belongs to f is refused:
// experimental_feature_disabled naming f while it is off, nil once it is on.
func (on FeaturesOn) Refusal(f ExperimentalFeature) error {
	if on.Has(f) {
		return nil
	}
	return errExperimentalFeatureDisabled.WithExtension("feature", string(f))
}

// ErrNoWayInWithoutFeature refuses switching a feature off to a caller who
// could not sign in any more: they would lock themself out, and could not
// switch it on again.
var ErrNoWayInWithoutFeature = apperrors.Invalid(ErrIdentityRequired.Code,
	"you would have no way to sign in with this feature off: set a password or link an identity at an enabled auth provider first")
