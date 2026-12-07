package identity_test

import (
	"errors"

	"testing"

	"github.com/azverinus/flagnetic/internal/domain/identity"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
)

func TestAProviderBelongsToTheFeatureOfItsPresetOrOfPlainOAuth2(t *testing.T) {
	for name, tc := range map[string]struct {
		p    identity.Provider
		want identity.Feature
	}{
		"github":                 {identity.Provider{Kind: identity.KindOAuth2, Preset: identity.PresetGitHub}, identity.FeatureGitHub},
		"google":                 {identity.Provider{Kind: identity.KindOIDC, Preset: identity.PresetGoogle}, identity.FeatureGoogle},
		"yandex":                 {identity.Provider{Kind: identity.KindOAuth2, Preset: identity.PresetYandex}, identity.FeatureYandex},
		"oauth2 without preset":  {identity.Provider{Kind: identity.KindOAuth2}, identity.FeatureOAuth2},
		"oidc without preset":    {identity.Provider{Kind: identity.KindOIDC}, ""},
		"google set up by hand":  {identity.Provider{Kind: identity.KindOIDC, OIDC: &identity.OIDC{Issuer: "https://accounts.google.com"}}, ""},
		"saml":                   {identity.Provider{Kind: identity.KindSAML}, ""},
		"oauth2 with its icon":   {identity.Provider{Kind: identity.KindOAuth2, Icon: identity.IconGitHub}, identity.FeatureOAuth2},
		"oidc with google's one": {identity.Provider{Kind: identity.KindOIDC, Icon: identity.IconGoogle}, ""},
	} {
		if got := tc.p.Feature(); got != tc.want {
			t.Errorf("%s belongs to %q, want %q", name, got, tc.want)
		}
	}
}

func TestAProviderWorksWhileItIsEnabledAndItsFeatureIsOn(t *testing.T) {
	github := identity.Provider{Kind: identity.KindOAuth2, Preset: identity.PresetGitHub}
	saml := identity.Provider{Kind: identity.KindSAML}
	for name, tc := range map[string]struct {
		p       identity.Provider
		enabled bool
		on      identity.FeaturesOn
		want    bool
	}{
		"enabled, its feature on":          {github, true, identity.FeaturesOn{identity.FeatureGitHub}, true},
		"enabled, nothing on":              {github, true, nil, false},
		"enabled, another feature on":      {github, true, identity.FeaturesOn{identity.FeatureOAuth2}, false},
		"disabled, its feature on":         {github, false, identity.FeaturesOn{identity.FeatureGitHub}, false},
		"of no feature, enabled":           {saml, true, nil, true},
		"of no feature, disabled":          {saml, false, nil, false},
		"of no feature, every feature on":  {saml, true, identity.FeaturesOn{identity.FeatureGitHub, identity.FeatureOAuth2}, true},
		"of no feature, disabled, some on": {saml, false, identity.FeaturesOn{identity.FeatureGitHub}, false},
	} {
		tc.p.Enabled = tc.enabled
		if got := tc.p.Works(tc.on); got != tc.want {
			t.Errorf("%s: works = %t, want %t", name, got, tc.want)
		}
	}
}

func TestAFeatureThatIsOffRefusesWhatBelongsToItAndNamesIt(t *testing.T) {
	github := identity.Provider{Kind: identity.KindOAuth2, Preset: identity.PresetGitHub}
	var e *apperrors.Error
	if err := github.FeatureRefusal(nil); !errors.As(err, &e) || e.Kind != apperrors.KindForbidden ||
		e.Code != "experimental_feature_disabled" || e.Extensions["feature"] != "github" {
		t.Errorf("refusal = %v, want experimental_feature_disabled naming github", err)
	}
	if err := github.FeatureRefusal(identity.FeaturesOn{identity.FeatureGitHub}); err != nil {
		t.Errorf("refused with its feature on: %v", err)
	}
	if err := (identity.Provider{Kind: identity.KindOIDC}).FeatureRefusal(nil); err != nil {
		t.Errorf("a provider of no feature refused: %v", err)
	}
}
