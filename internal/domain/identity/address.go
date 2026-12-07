package identity

import "slices"

// Address is an email address an identity provider says a person's account
// has.
type Address struct {
	Email string
	// Primary is whether it is the one the provider writes to.
	Primary bool
	// Verified is whether the provider says it confirmed that the person
	// receives mail there.
	Verified bool
}

// addressRule is which addresses of an account a preset's provider may take.
type addressRule int

const (
	// claimedAddress: the provider claims one address and lists none.
	claimedAddress addressRule = iota
	// verifiedAddress: one the provider confirmed, never another.
	verifiedAddress
	// listedAddress: any of them, as the provider never says one is verified.
	listedAddress
)

// WithAddress returns c with the one of the account's addresses that p's
// preset takes as the person's email: one in p's domains, the primary one
// before the others, else the primary one, else none. An account often has a
// personal address as its primary one and the work address beside it, and the
// work address is what p vouches for. A provider whose preset lists no
// addresses keeps the email it claims.
func (p Provider) WithAddress(c VerifiedClaims, addresses []Address) VerifiedClaims {
	rule := presets[p.Preset].addresses
	if rule == claimedAddress {
		return c
	}
	c.Email, c.EmailVerified = "", false
	for _, wanted := range []func(Address) bool{
		func(a Address) bool { return a.Primary && p.VouchesForEmail(a.Email) },
		func(a Address) bool { return p.VouchesForEmail(a.Email) },
		func(a Address) bool { return a.Primary },
	} {
		i := slices.IndexFunc(addresses, func(a Address) bool {
			return a.Email != "" && (a.Verified || rule == listedAddress) && wanted(a)
		})
		if i >= 0 {
			c.Email, c.EmailVerified = addresses[i].Email, addresses[i].Verified
			return c
		}
	}
	return c
}
