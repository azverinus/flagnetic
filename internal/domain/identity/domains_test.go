package identity_test

import (
	"slices"
	"testing"

	"github.com/azverinus/flagnetic/internal/domain/identity"
)

func TestAMaskVouchesForEverySubdomainAndNotForTheDomainItself(t *testing.T) {
	mask := identity.Provider{Domains: []string{"*.acme.ru"}}
	both := identity.Provider{Domains: []string{"acme.ru", "*.acme.ru"}}
	for domain, want := range map[string]struct{ mask, both bool }{
		"a.acme.ru":        {true, true},
		"a.b.acme.ru":      {true, true},
		"A.Acme.RU":        {true, true},
		"acme.ru":          {false, true},
		"xacme.ru":         {false, false},
		"a.xacme.ru":       {false, false},
		"acme.ru.evil.com": {false, false},
		"a.acme.ru.":       {false, false},
		".acme.ru":         {false, false},
		"a..acme.ru":       {false, false},
		"*.acme.ru":        {false, false},
		"-a.acme.ru":       {false, false},
		"a b.acme.ru":      {false, false},
		"Kate.acme.ru":     {false, false},
		"":                 {false, false},
	} {
		if got := mask.VouchesForEmail("ada@" + domain); got != want.mask {
			t.Errorf("*.acme.ru vouches for ada@%s = %v, want %v", domain, got, want.mask)
		}
		if got := both.VouchesForEmail("ada@" + domain); got != want.both {
			t.Errorf("acme.ru and *.acme.ru vouch for ada@%s = %v, want %v", domain, got, want.both)
		}
		if got := mask.VouchesForDomain(domain); got != want.mask {
			t.Errorf("*.acme.ru vouches for the domain %q = %v, want %v", domain, got, want.mask)
		}
	}
}

func TestAMaskIsTheWholeLeftmostLabelOfANameWithTwoMore(t *testing.T) {
	in := validInput()
	in.Domains = []string{" *.Acme.RU. ", "*.acme.ru", "acme.ru", "*.dev.acme.ru"}
	got, err := identity.CheckProviderInput(in)
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"*.acme.ru", "acme.ru", "*.dev.acme.ru"}; !slices.Equal(got.Domains, want) {
		t.Errorf("domains = %v, want %v", got.Domains, want)
	}
	for _, d := range []string{"*", "*.", "*.ru", "a.*.ru", "a*.acme.ru", "*a.acme.ru", "**.acme.ru", "*.*.acme.ru", "acme.*", "*acme.ru", "*..acme.ru"} {
		in = validInput()
		in.Domains = []string{"example.com", d}
		vs := violationsOf(t, errOf(identity.CheckProviderInput(in)))
		if len(vs) != 1 || vs[0].Pointer != "/domains/1" || vs[0].Code != "invalid_domain" {
			t.Errorf("%q: violations = %+v, want invalid_domain at /domains/1", d, vs)
		}
	}
}

func TestResolutionLinksAndProvisionsTheEmailsAMaskCovers(t *testing.T) {
	p := provider(true, true, true)
	p.Domains = []string{"*.acme.ru"}
	for _, tc := range []struct {
		name string
		in   identity.ResolveInput
		want identity.ResolveAction
	}{
		{"links", identity.ResolveInput{Provider: p, Claims: claims("ada@dev.acme.ru", true), ByEmail: known(identity.MemberActive)}, identity.LinkByEmail},
		{"provisions", identity.ResolveInput{Provider: p, Claims: claims("ada@a.b.acme.ru", true)}, identity.Provision},
		{"refuses the domain itself", identity.ResolveInput{Provider: p, Claims: claims("ada@acme.ru", true)}, 0},
	} {
		if got, err := identity.Resolve(tc.in); got.Action != tc.want || (err == nil) != (tc.want != 0) {
			t.Errorf("%s: %v, %v", tc.name, got.Action, err)
		}
	}
	if got := identity.InvitationProviders([]identity.Provider{p}, "ada@dev.acme.ru", ""); len(got) != 1 {
		t.Errorf("the providers accepting an invitation of a covered email = %v", got)
	}
}
