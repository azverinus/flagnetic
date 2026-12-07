package access_test

import (
	"slices"
	"testing"

	"github.com/azverinus/flagnetic/internal/domain/access"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
)

// passkeysOn are the settings of a fresh instance that switched passkeys on.
func passkeysOn() access.AuthSettings {
	s := access.DefaultAuthSettings
	s.Features = s.Features.With(access.FeaturePasskeys, true)
	return s
}

func TestEveryExperimentalFeatureIsOffUntilSwitchedOn(t *testing.T) {
	all := access.ExperimentalFeatures()
	want := []access.ExperimentalFeature{"passkeys", "github", "google", "yandex", "oauth2"}
	if !slices.Equal(all, want) {
		t.Fatalf("the features = %v, want %v", all, want)
	}
	for _, f := range all {
		if got, ok := access.ParseExperimentalFeature(string(f)); !ok || got != f {
			t.Errorf("parsing %s = %s, %v", f, got, ok)
		}
		if access.DefaultAuthSettings.Features.Has(f) {
			t.Errorf("%s is on by default", f)
		}
		e, ok := apperrors.From(access.DefaultAuthSettings.Features.Refusal(f))
		if !ok || e.Kind != apperrors.KindForbidden || e.Code != "experimental_feature_disabled" || e.Extensions["feature"] != string(f) {
			t.Errorf("the refusal of %s = %+v, want experimental_feature_disabled naming it", f, e)
		}
	}
	for _, unknown := range []string{"", "Passkeys", "saml"} {
		if _, ok := access.ParseExperimentalFeature(unknown); ok {
			t.Errorf("%q is taken for a feature", unknown)
		}
	}
}

func TestSwitchingAnExperimentalFeatureLeavesTheOthers(t *testing.T) {
	none := access.FeaturesOn(nil)
	both := none.With(access.FeatureOAuth2, true).With(access.FeaturePasskeys, true).With(access.FeaturePasskeys, true)
	if !slices.Equal(both, access.FeaturesOn{access.FeaturePasskeys, access.FeatureOAuth2}) {
		t.Errorf("two switched on = %v, want each once, in the features' order", both)
	}
	if err := both.Refusal(access.FeaturePasskeys); err != nil {
		t.Errorf("the refusal of a feature that is on = %v", err)
	}
	one := both.With(access.FeaturePasskeys, false)
	if one.Has(access.FeaturePasskeys) || !one.Has(access.FeatureOAuth2) || !both.Has(access.FeaturePasskeys) {
		t.Errorf("switching one off = %v, and left %v", one, both)
	}
	// What a later version stored and this one does not know is no feature.
	if got := (access.FeaturesOn{"telepathy", access.FeatureGitHub}).With(access.FeatureGoogle, true); !slices.Equal(got, access.FeaturesOn{access.FeatureGitHub, access.FeatureGoogle}) {
		t.Errorf("with an unknown one = %v", got)
	}
}

func TestWithPasskeysOffNoPasskeyIsAWayInAndNoneIsAsked(t *testing.T) {
	s := passkeysOn()
	s.PasskeyRequired = access.PasskeyRequiredEveryone
	s.SSOEnforcedDomains = []access.EnforcedDomain{{Domain: "corp.example", Provider: "corp"}}
	off := s
	off.Features = s.Features.With(access.FeaturePasskeys, false)

	for _, email := range []string{"", "ann@example.com", "ann@corp.example"} {
		for name, err := range map[string]error{
			"signing in":           off.PasskeyRefusal(email),
			"an invitation":        off.InvitationPasskeyRefusal(email),
			"re-authenticating":    off.PasskeyProofRefusal(email),
			"an open session":      off.SessionRefusal(access.SignInPasskey, "", email),
			"the feature's switch": off.Features.Refusal(access.FeaturePasskeys),
		} {
			assertRefusal(t, err, "experimental_feature_disabled", "")
			if t.Failed() {
				t.Fatalf("%s for %q", name, email)
			}
		}
	}
	for held, want := range map[int]access.PendingPurpose{0: access.PendingEnrol, 1: access.PendingSecondFactor} {
		if got, owed := s.OwedAfterPassword(access.Member{}, held); !owed || got != want {
			t.Errorf("on, with %d passkeys: owed %q, %v; want %q", held, got, owed, want)
		}
		if got, owed := off.OwedAfterPassword(access.Member{}, held); owed || got != "" {
			t.Errorf("off, with %d passkeys: owed %q, %v; want nothing", held, got, owed)
		}
	}
	if off.SessionRefusal(access.SignInLocal, "", "ann@example.com") != nil {
		t.Error("a password session is refused with passkeys off")
	}
	if s.Equal(off) {
		t.Error("settings that differ in a feature are equal")
	}

	// Re-authenticating asks for no passkey sign-in, only that the domain is
	// not enforced.
	s.PasskeySignInEnabled = false
	assertRefusal(t, s.PasskeyProofRefusal("ann@example.com"), "", "")
	assertRefusal(t, s.PasskeyProofRefusal("ann@corp.example"), "sso_required", "corp")
}
