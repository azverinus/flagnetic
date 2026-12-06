package identity

import (
	"errors"
	"slices"
	"strconv"
	"strings"
)

const maxRequiredGroups = 50

// ErrGroupNotAllowed refuses a person in none of the provider's required
// groups.
var ErrGroupNotAllowed = errors.New("identity: the signed-in subject is in none of the provider's required groups")

// checkRequiredGroups returns groups without repeats, in the order given and
// never nil. A name is kept as it is written, spaces and case included, since
// it is matched exactly as the directory writes it.
func checkRequiredGroups(v *violations, groups []string) []string {
	if len(groups) > maxRequiredGroups {
		v.add("/required_groups", "too_many_groups", "a provider requires at most 50 groups", map[string]any{"max": maxRequiredGroups})
		return groups
	}
	out := make([]string, 0, len(groups))
	for i, g := range groups {
		if strings.TrimSpace(g) == "" {
			v.add("/required_groups/"+strconv.Itoa(i), "blank", "the group must not be blank", nil)
			continue
		}
		if !slices.Contains(out, g) {
			out = append(out, g)
		}
	}
	return out
}

// CheckRequiredGroups refuses ErrGroupNotAllowed a person who claims none of
// the provider's required groups; a provider that requires none admits
// everybody. Claims without a usable groups claim are refused too: a group
// mapping may leave a person's access as it was when the claim is missing, but
// here that would admit everybody once the identity provider stops sending it.
func (p Provider) CheckRequiredGroups(c VerifiedClaims) error {
	if len(p.RequiredGroups) == 0 {
		return nil
	}
	if c.HasGroups && slices.ContainsFunc(c.Groups, func(g string) bool { return slices.Contains(p.RequiredGroups, g) }) {
		return nil
	}
	return ErrGroupNotAllowed
}
