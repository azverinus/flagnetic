package identity

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const (
	maxDomains      = 100
	maxDomainLength = 253
	// maskPrefix starts a domain mask: `*.acme.ru` is every subdomain of
	// acme.ru, at any depth, and not acme.ru itself.
	maskPrefix = "*."
)

// A domain is dot-separated labels of letters, digits and hyphens, none
// starting or ending with a hyphen, with at least two labels.
var domainPattern = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)

// checkDomains returns domains trimmed, lowercased, without a trailing dot
// and without repeats, in the order given. Each is a domain or a mask: a star
// as the whole leftmost label of a domain, so a mask always names at least
// the two labels somebody registered and never a whole top-level domain.
func checkDomains(v *violations, domains []string) []string {
	if len(domains) == 0 {
		v.add("/domains", "domains_required", "a provider vouches for at least one email domain", nil)
		return domains
	}
	if len(domains) > maxDomains {
		v.add("/domains", "too_many_domains", "a provider names at most 100 domains", map[string]any{"max": maxDomains})
		return domains
	}
	out := make([]string, 0, len(domains))
	for i, d := range domains {
		d = strings.TrimSuffix(strings.ToLower(strings.TrimSpace(d)), ".")
		if len(d) > maxDomainLength || !domainPattern.MatchString(strings.TrimPrefix(d, maskPrefix)) {
			v.add("/domains/"+strconv.Itoa(i), "invalid_domain",
				"a domain is a host name such as example.com, or *.example.com for its subdomains, without an at sign or a scheme", nil)
			continue
		}
		if !slices.Contains(out, d) {
			out = append(out, d)
		}
	}
	return out
}

// VouchesForEmail reports whether email's domain is one the provider vouches
// for.
func (p Provider) VouchesForEmail(email string) bool {
	at := strings.LastIndexByte(email, '@')
	return at > 0 && p.VouchesForDomain(email[at+1:])
}

// VouchesForDomain reports whether domain, whatever the case of its ASCII
// letters, is one of the provider's or a subdomain one of its masks covers. A
// subdomain is not the domain, and the domain is not covered by its mask. What
// is not a host name, such as a mask itself, is vouched for by nothing.
func (p Provider) VouchesForDomain(domain string) bool {
	domain = FoldEmail(domain)
	if !domainPattern.MatchString(domain) {
		return false
	}
	return slices.ContainsFunc(p.Domains, func(d string) bool {
		if parent, mask := strings.CutPrefix(d, maskPrefix); mask {
			return strings.HasSuffix(domain, "."+parent)
		}
		return d == domain
	})
}
