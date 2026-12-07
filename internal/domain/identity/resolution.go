package identity

import (
	"errors"
	"strings"

	"github.com/azverinus/flagnetic/internal/shared/id"
)

// Member is the identity context's view of a member of the instance, which
// the access context owns.
type Member struct{}

// MemberID identifies a member.
type MemberID = id.Of[Member]

// MemberStatus is where a member stands: invited and not yet active, active,
// or deactivated.
type MemberStatus string

// The statuses a member has.
const (
	MemberInvited     MemberStatus = "invited"
	MemberActive      MemberStatus = "active"
	MemberDeactivated MemberStatus = "deactivated"
)

// KnownMember is a member the instance holds, as resolution sees them.
type KnownMember struct {
	ID     MemberID
	Status MemberStatus
}

// Refusals of a verified subject that matches no member who may sign in.
var (
	// ErrMemberNotFound refuses a subject no rule lets in.
	ErrMemberNotFound = errors.New("identity: no member matches the signed-in subject")
	// ErrEmailNotAllowed refuses a subject linked to nobody whose email is
	// outside the provider's domains, or whose Google account is of no
	// Workspace of those domains: a personal address or account, where the
	// provider admits work ones.
	ErrEmailNotAllowed = errors.New("identity: the email or its account is outside the provider's domains")
	// ErrMemberDeactivated refuses a subject whose member was deactivated.
	ErrMemberDeactivated = errors.New("identity: the member is deactivated")
)

// ResolveAction is what resolution decides to do for a verified subject.
type ResolveAction int

// The ways a verified subject becomes a member signing in.
const (
	// SignInLinked signs in the member the subject is already linked to.
	SignInLinked ResolveAction = iota + 1
	// LinkByEmail links the subject to the active member holding its email.
	LinkByEmail
	// LinkProvisioned links the subject to the member the provider's directory
	// provisioned with it as their external ID.
	LinkProvisioned
	// Provision creates an active member for the subject and links it.
	Provision
	// ActivateInvited activates the invited member holding the subject's
	// email, redeeming their invitation, and links the subject to them.
	ActivateInvited
	// ActivateLinked activates the invited member the subject is linked to
	// already, redeeming their invitation.
	ActivateLinked
)

// ResolveInput is what resolution judges.
type ResolveInput struct {
	Provider Provider
	Claims   VerifiedClaims
	// Linked is the member the subject is linked to at the provider, nil when
	// it is linked to none.
	Linked *KnownMember
	// Provisioned is the member the provider provisioned through SCIM whose
	// external ID is the subject; nil when there is none. Only looked for when
	// the subject is linked to no one.
	Provisioned *KnownMember
	// ByEmail is the member holding Claims.Email, whatever its case; nil when
	// none does.
	ByEmail *KnownMember
}

// Resolution is the decision for a verified subject.
type Resolution struct {
	Action ResolveAction
	// Member is the member signing in or linked; zero for Provision.
	Member MemberID
}

// Resolve decides which member a verified subject signs in as, by the first
// rule that holds:
//
//  1. the subject is linked: that member, however the email reads now, and no
//     provider domain is asked for, since the link itself is the proof; an
//     invited one is activated, as accepting their invitation would;
//  2. the subject is the external ID of a member the provider provisioned: that
//     member, active, however the email reads and whether or not it is the
//     provider's to vouch for: the directory named the person itself;
//  3. the email is not one the provider vouches for (in its domains, and
//     verified when the provider requires it): no member, whoever holds it. An
//     address outside the domains is ErrEmailNotAllowed, which says so to the
//     person; one that is unverified, or no address at all, is not. Where the
//     preset is Google, an account of no Workspace of the domains is
//     ErrEmailNotAllowed too, unless its address was invited;
//  4. a member holds the email: a deactivated one is refused as such, an
//     active one is linked when the provider links by email, and an invited
//     one is activated and linked whether or not it does, since the provider
//     vouching for the address proves what accepting the invitation would;
//  5. the provider provisions: a new member.
//
// Anything else is ErrMemberNotFound; a deactivated member is
// ErrMemberDeactivated.
func Resolve(in ResolveInput) (Resolution, error) {
	if l := in.Linked; l != nil {
		if l.Status == MemberDeactivated {
			return Resolution{}, ErrMemberDeactivated
		}
		if l.Status == MemberInvited {
			return Resolution{Action: ActivateLinked, Member: l.ID}, nil
		}
		return Resolution{Action: SignInLinked, Member: l.ID}, nil
	}
	if p := in.Provisioned; p != nil {
		switch p.Status {
		case MemberDeactivated:
			return Resolution{}, ErrMemberDeactivated
		case MemberActive:
			return Resolution{Action: LinkProvisioned, Member: p.ID}, nil
		}
		return Resolution{}, ErrMemberNotFound
	}
	if !in.Vouched() {
		if strings.Contains(in.Claims.Email, "@") && (!in.Provider.VouchesForEmail(in.Claims.Email) || !in.Provider.hosts(in.Claims)) {
			return Resolution{}, ErrEmailNotAllowed
		}
		return Resolution{}, ErrMemberNotFound
	}
	if m := in.ByEmail; m != nil {
		switch {
		case m.Status == MemberDeactivated:
			return Resolution{}, ErrMemberDeactivated
		case m.Status == MemberInvited:
			return Resolution{Action: ActivateInvited, Member: m.ID}, nil
		case in.Provider.LinkByEmail:
			return Resolution{Action: LinkByEmail, Member: m.ID}, nil
		}
		return Resolution{}, ErrMemberNotFound
	}
	if in.Provider.AutoProvision {
		return Resolution{Action: Provision}, nil
	}
	return Resolution{}, ErrMemberNotFound
}

// Vouched reports whether the provider vouches for the person as the holder of
// their email: it vouches for the address and, where its preset is Google, the
// person's account is of a Workspace of its domains or the address was invited.
// Anyone may open a personal Google account on a company address, which Google
// calls verified and which outlives their employment, so the address alone
// proves nothing there; an invitation names the address by the choice of
// somebody who may invite, so it needs no more than the address.
func (in ResolveInput) Vouched() bool {
	invited := in.ByEmail != nil && in.ByEmail.Status == MemberInvited
	return in.Provider.Vouches(in.Claims) && (invited || in.Provider.hosts(in.Claims))
}

// Vouches reports whether the provider vouches for the address claims hold: it
// is in one of its domains, and verified where the provider requires
// verification.
func (p Provider) Vouches(c VerifiedClaims) bool {
	if p.requiresVerifiedEmail() && !c.EmailVerified {
		return false
	}
	return p.VouchesForEmail(c.Email)
}

// hosts reports whether the account claims describe belongs to a Workspace of
// the provider's domains, true of any account where the preset does not ask.
func (p Provider) hosts(c VerifiedClaims) bool {
	return !presets[p.Preset].workspaceOnly || p.VouchesForDomain(c.HostedDomain)
}

// requiresVerifiedEmail is false for a SAML provider, which has no
// verification of its own to ask for.
func (p Provider) requiresVerifiedEmail() bool {
	return (p.OIDC != nil && p.OIDC.RequireVerifiedEmail) || (p.OAuth2 != nil && p.OAuth2.RequireVerifiedEmail)
}

// refusesEveryEmail reports whether p vouches for nobody by their email: it
// requires a verified one, and its preset's provider never says one is.
func (p Provider) refusesEveryEmail() bool {
	return p.requiresVerifiedEmail() && presets[p.Preset].addresses == listedAddress
}

// InvitationProviders returns those of providers signing in through which
// accepts the invitation of email, in their order: those vouching for the
// email, as resolution activates an invited member they vouch for, and only
// enforced, the slug of the provider the email's domain is enforced to when
// it is, since signing in elsewhere is refused then. One that requires a
// verified email its preset never has is left out, as it would refuse whoever
// is sent there.
func InvitationProviders(providers []Provider, email, enforced string) []Provider {
	out := make([]Provider, 0, len(providers))
	for _, p := range providers {
		if p.VouchesForEmail(email) && !p.refusesEveryEmail() && (enforced == "" || p.Slug == enforced) {
			out = append(out, p)
		}
	}
	return out
}

// MemberName is the display name a provisioned member gets: the provider's
// name claim, else the email.
func (c VerifiedClaims) MemberName() string {
	if name := strings.TrimSpace(c.Name); name != "" {
		return name
	}
	return c.Email
}

// FoldEmail lowercases the ASCII letters of email and nothing else. Emails
// are matched as ASCII-case-insensitive byte strings: Unicode folding maps
// U+212A KELVIN SIGN to k, so "Kate@acme.uk" written with it would be taken
// for kate@acme.uk and its holder for another member.
func FoldEmail(email string) string {
	return strings.Map(func(r rune) rune {
		if r >= 'A' && r <= 'Z' {
			return r + ('a' - 'A')
		}
		return r
	}, email)
}

// SameEmail reports whether a and b are one address, ignoring the case of
// ASCII letters only.
func SameEmail(a, b string) bool { return FoldEmail(a) == FoldEmail(b) }
