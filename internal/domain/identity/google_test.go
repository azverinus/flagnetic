package identity_test

import (
	"errors"
	"testing"

	"github.com/azverinus/flagnetic/internal/domain/identity"
)

// google is a provider of the Google preset that links and provisions, with
// domains as its own.
func google(domains ...string) identity.Provider {
	p := provider(true, true, true)
	p.Preset, p.Domains = identity.PresetGoogle, domains
	return p
}

func TestGoogleLinksAndProvisionsOnlyWorkspaceAccountsOfItsDomains(t *testing.T) {
	account := func(email, hostedDomain string) identity.VerifiedClaims {
		c := claims(email, true)
		c.HostedDomain = hostedDomain
		return c
	}
	unverified := claims("x@example.com", false)
	for _, tc := range []struct {
		name    string
		in      identity.ResolveInput
		want    identity.ResolveAction
		wantErr error
	}{
		{"a Workspace account is provisioned", identity.ResolveInput{Provider: google("example.com"), Claims: account("x@example.com", "example.com")}, identity.Provision, nil},
		{"a Workspace account is linked by email", identity.ResolveInput{Provider: google("example.com"), Claims: account("x@example.com", "example.com"), ByEmail: known(identity.MemberActive)}, identity.LinkByEmail, nil},
		{"a Workspace account accepts an invitation", identity.ResolveInput{Provider: google("example.com"), Claims: account("x@example.com", "example.com"), ByEmail: known(identity.MemberInvited)}, identity.ActivateInvited, nil},
		{"the hosted domain counts whatever its case", identity.ResolveInput{Provider: google("example.com"), Claims: account("x@example.com", "Example.COM")}, identity.Provision, nil},
		{"a mask covers the hosted domain", identity.ResolveInput{Provider: google("*.example.com"), Claims: account("x@dev.example.com", "dev.example.com")}, identity.Provision, nil},
		{"a mask does not cover the domain it is under", identity.ResolveInput{Provider: google("*.example.com"), Claims: account("x@dev.example.com", "example.com")}, 0, identity.ErrEmailNotAllowed},
		{"the hosted domain may be another of the provider's domains", identity.ResolveInput{Provider: google("example.com", "example.org"), Claims: account("x@example.org", "example.com")}, identity.Provision, nil},
		{"a personal account on a company address is not provisioned", identity.ResolveInput{Provider: google("example.com"), Claims: account("x@example.com", "")}, 0, identity.ErrEmailNotAllowed},
		{"a personal account on a company address is not linked", identity.ResolveInput{Provider: google("example.com"), Claims: account("x@example.com", ""), ByEmail: known(identity.MemberActive)}, 0, identity.ErrEmailNotAllowed},
		{"a personal account on an invited address accepts the invitation", identity.ResolveInput{Provider: google("example.com"), Claims: account("x@example.com", ""), ByEmail: known(identity.MemberInvited)}, identity.ActivateInvited, nil},
		{"an unverified invited address of a personal account is refused for the account", identity.ResolveInput{Provider: google("example.com"), Claims: unverified, ByEmail: known(identity.MemberInvited)}, 0, identity.ErrEmailNotAllowed},
		{"an invitation outside the domains is not accepted", identity.ResolveInput{Provider: google("example.com"), Claims: account("x@elsewhere.org", "example.com"), ByEmail: known(identity.MemberInvited)}, 0, identity.ErrEmailNotAllowed},
		{"a deactivated member is not revealed to a personal account", identity.ResolveInput{Provider: google("example.com"), Claims: account("x@example.com", ""), ByEmail: known(identity.MemberDeactivated)}, 0, identity.ErrEmailNotAllowed},
		{"an account of another Workspace is refused", identity.ResolveInput{Provider: google("example.com"), Claims: account("x@example.com", "elsewhere.org")}, 0, identity.ErrEmailNotAllowed},
		{"the hosted domain does not stand in for the email's", identity.ResolveInput{Provider: google("example.com"), Claims: account("x@elsewhere.org", "example.com")}, 0, identity.ErrEmailNotAllowed},
		{"an unverified address of a personal account is refused for the account", identity.ResolveInput{Provider: google("example.com"), Claims: unverified}, 0, identity.ErrEmailNotAllowed},
		{"an account without an address has none to name", identity.ResolveInput{Provider: google("example.com"), Claims: account("", "")}, 0, identity.ErrMemberNotFound},
		{"a personal account already linked signs in", identity.ResolveInput{Provider: google("example.com"), Claims: account("x@example.com", ""), Linked: known(identity.MemberActive)}, identity.SignInLinked, nil},
		{"any other provider asks for no hosted domain", identity.ResolveInput{Provider: provider(true, true, true), Claims: account("x@example.com", "")}, identity.Provision, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := identity.Resolve(tc.in)
			if !errors.Is(err, tc.wantErr) || got.Action != tc.want {
				t.Errorf("Resolve = %v, %v; want action %v, error %v", got.Action, err, tc.want, tc.wantErr)
			}
		})
	}
}
