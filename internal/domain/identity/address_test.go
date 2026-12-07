package identity_test

import (
	"testing"

	"github.com/azverinus/flagnetic/internal/domain/identity"
)

func TestAPresetChoosesWhichAddressOfAnAccountItTakes(t *testing.T) {
	const work, dev, home, other = "ada@example.com", "ada@dev.example.com", "ada@home.org", "ada@other.org"
	verified := func(email string) identity.Address { return identity.Address{Email: email, Verified: true} }
	primary := func(a identity.Address) identity.Address { a.Primary = true; return a }
	unverified := func(email string) identity.Address { return identity.Address{Email: email} }
	for _, tc := range []struct {
		name         string
		preset       identity.Preset
		domains      []string
		addresses    []identity.Address
		want         string
		wantVerified bool
	}{
		{"GitHub: the verified address in the domains before the primary one", identity.PresetGitHub, nil, []identity.Address{primary(verified(home)), verified(other), verified(work)}, work, true},
		{"GitHub: whatever the case of its domain", identity.PresetGitHub, nil, []identity.Address{primary(verified(home)), verified("ada@Example.COM")}, "ada@Example.COM", true},
		{"GitHub: a mask covers the address", identity.PresetGitHub, []string{"*.example.com"}, []identity.Address{primary(verified(work)), verified(dev)}, dev, true},
		{"GitHub: of several in the domains the primary one", identity.PresetGitHub, []string{"example.com", "*.example.com"}, []identity.Address{verified(dev), primary(verified(work))}, work, true},
		{"GitHub: of several in the domains and none primary the first", identity.PresetGitHub, []string{"example.com", "*.example.com"}, []identity.Address{primary(verified(home)), verified(dev), verified(work)}, dev, true},
		{"GitHub: an unverified address in the domains does not count", identity.PresetGitHub, nil, []identity.Address{unverified(work), verified(other), primary(verified(home))}, home, true},
		{"GitHub: nor an unverified primary one", identity.PresetGitHub, nil, []identity.Address{primary(unverified(work)), verified(other)}, "", false},
		{"GitHub: no address at all", identity.PresetGitHub, nil, nil, "", false},
		{"Yandex: the address in the domains before the default one, unverified", identity.PresetYandex, nil, []identity.Address{primary(unverified(home)), unverified(work)}, work, false},
		{"Yandex: else the default one", identity.PresetYandex, nil, []identity.Address{unverified(other), primary(unverified(home))}, home, false},
		{"Yandex: an account without an address", identity.PresetYandex, nil, []identity.Address{primary(unverified(""))}, "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := provider(true, true, true)
			p.Preset = tc.preset
			if tc.domains != nil {
				p.Domains = tc.domains
			}
			got := p.WithAddress(claims("profile@example.com", true), tc.addresses)
			if got.Email != tc.want || got.EmailVerified != tc.wantVerified || got.Subject != "sub-1" {
				t.Errorf("chose %q, verified %v, of subject %q; want %q, %v", got.Email, got.EmailVerified, got.Subject, tc.want, tc.wantVerified)
			}
		})
	}
}

func TestAProviderWithoutAnAddressListKeepsTheEmailItClaims(t *testing.T) {
	for _, preset := range []identity.Preset{"", identity.PresetGoogle} {
		p := provider(true, true, true)
		p.Preset = preset
		if got := p.WithAddress(claims("ada@example.com", true), nil); got.Email != "ada@example.com" || !got.EmailVerified {
			t.Errorf("preset %q: %+v", preset, got)
		}
	}
}
