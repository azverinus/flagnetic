package identity_test

import (
	"errors"
	"fmt"
	"slices"
	"testing"

	"github.com/azverinus/flagnetic/internal/domain/identity"
)

func TestAProviderWithRequiredGroupsAdmitsOnlyTheirMembers(t *testing.T) {
	groups := func(names ...string) identity.VerifiedClaims {
		return identity.VerifiedClaims{Subject: "sub-1", Groups: names, HasGroups: true}
	}
	for _, tc := range []struct {
		name     string
		required []string
		claims   identity.VerifiedClaims
		admitted bool
	}{
		{"none required, none claimed", nil, identity.VerifiedClaims{}, true},
		{"none required, some claimed", []string{}, groups("eng"), true},
		{"the one required", []string{"eng"}, groups("ops", "eng"), true},
		{"one of several required", []string{"eng", "acme/backend"}, groups("acme/backend"), true},
		{"another group", []string{"eng"}, groups("ops"), false},
		{"another case", []string{"eng"}, groups("Eng"), false},
		{"part of the name", []string{"acme/backend"}, groups("acme", "backend"), false},
		{"in no group", []string{"eng"}, groups(), false},
		// A claim that is missing or is not a list of strings says nothing of
		// the person's groups: admitting them would admit everybody once the
		// identity provider stops sending it.
		{"no usable claim", []string{"eng"}, identity.VerifiedClaims{Subject: "sub-1"}, false},
		{"groups beside a claim that is not usable", []string{"eng"}, identity.VerifiedClaims{Groups: []string{"eng"}}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := identity.Provider{RequiredGroups: tc.required}.CheckRequiredGroups(tc.claims)
			if tc.admitted && err != nil || !tc.admitted && !errors.Is(err, identity.ErrGroupNotAllowed) {
				t.Errorf("CheckRequiredGroups = %v, want admitted %v", err, tc.admitted)
			}
		})
	}
}

func TestRequiredGroupsAreKeptAsGivenWithoutRepeats(t *testing.T) {
	in := validInput()
	in.RequiredGroups = []string{"Eng", "acme/backend", "eng", "Eng", " padded "}
	in, err := identity.CheckProviderInput(in)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"Eng", "acme/backend", "eng", " padded "}
	p := newProvider(t)
	if p.RequiredGroups == nil || len(p.RequiredGroups) != 0 {
		t.Errorf("required groups of a provider that names none = %#v, want an empty list", p.RequiredGroups)
	}
	if !slices.Equal(in.RequiredGroups, want) {
		t.Errorf("required groups = %q, want %q", in.RequiredGroups, want)
	}

	changed, err := p.CheckChange(identity.ProviderChange{RequiredGroups: &want})
	if err != nil || !slices.Equal(changed.RequiredGroups, want) || changed.Same(p) {
		t.Errorf("an edit naming groups = %q, %v, same %v", changed.RequiredGroups, err, changed.Same(p))
	}
	emptied, err := changed.CheckChange(identity.ProviderChange{RequiredGroups: &[]string{}})
	if err != nil || emptied.RequiredGroups == nil || len(emptied.RequiredGroups) != 0 {
		t.Errorf("an edit naming no groups = %#v, %v; want an empty list", emptied.RequiredGroups, err)
	}
	kept, err := changed.CheckChange(identity.ProviderChange{DisplayName: new("Renamed")})
	if err != nil || !slices.Equal(kept.RequiredGroups, want) {
		t.Errorf("an edit of something else = %q, %v; want the groups kept", kept.RequiredGroups, err)
	}
}

func TestAProviderRequiresAtMost50GroupsAndNoBlankOne(t *testing.T) {
	groups := make([]string, 51)
	for i := range groups {
		groups[i] = fmt.Sprintf("group-%d", i)
	}
	in := validInput()
	in.RequiredGroups = groups[:50]
	if got, err := identity.CheckProviderInput(in); err != nil || len(got.RequiredGroups) != 50 {
		t.Fatalf("50 groups = %d kept, %v", len(got.RequiredGroups), err)
	}

	in.RequiredGroups = groups
	_, err := identity.CheckProviderInput(in)
	if vs := violationsOf(t, err); len(vs) != 1 || vs[0].Pointer != "/required_groups" || vs[0].Code != "too_many_groups" || vs[0].Params["max"] != 50 {
		t.Errorf("51 groups = %+v, want too_many_groups at /required_groups with max 50", vs)
	}

	blank := []string{"eng", " "}
	_, err = newProvider(t).CheckChange(identity.ProviderChange{RequiredGroups: &blank})
	if vs := violationsOf(t, err); len(vs) != 1 || vs[0].Pointer != "/required_groups/1" || vs[0].Code != "blank" {
		t.Errorf("a blank group = %+v, want blank at /required_groups/1", vs)
	}
}
