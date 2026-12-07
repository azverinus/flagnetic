package access

import (
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
)

// PasskeyRequirement is of whom the instance requires a passkey with their
// password. It never concerns a sign-in with a passkey alone, which is proof
// enough, nor one through an auth provider, which has factors of its own.
type PasskeyRequirement string

// Of whom a passkey is required.
const (
	// PasskeyRequiredOff requires a passkey of nobody. A member who holds one
	// confirms their password with it all the same.
	PasskeyRequiredOff PasskeyRequirement = "off"
	// PasskeyRequiredInstanceAdmins requires one of instance admins, whose
	// accounts cost the most to lose.
	PasskeyRequiredInstanceAdmins PasskeyRequirement = "instance_admins"
	// PasskeyRequiredEveryone requires one of everybody who signs in with a
	// password.
	PasskeyRequiredEveryone PasskeyRequirement = "everyone"
)

// Covers reports whether the requirement asks a passkey of m.
func (r PasskeyRequirement) Covers(m Member) bool {
	return r == PasskeyRequiredEveryone || (r == PasskeyRequiredInstanceAdmins && m.InstanceAdmin)
}

func (r PasskeyRequirement) known() bool {
	return r == PasskeyRequiredOff || r == PasskeyRequiredInstanceAdmins || r == PasskeyRequiredEveryone
}

// SecondFactor is what confirmed the password a session opened with.
type SecondFactor string

// SecondFactorPasskey is a passkey of the member.
const SecondFactorPasskey SecondFactor = "passkey"

// OwedAfterPassword returns what m, who holds passkeys of them and whose
// password proved right, still owes before a session opens: confirming with a
// passkey when they hold one, whatever the requirement, and registering their
// first when they hold none and the requirement covers them. It returns false
// when the password is enough, as it is for everybody while passkeys are
// switched off.
func (s AuthSettings) OwedAfterPassword(m Member, passkeys int) (PendingPurpose, bool) {
	switch {
	case !s.Features.Has(FeaturePasskeys):
		return "", false
	case passkeys > 0:
		return PendingSecondFactor, true
	case s.PasskeyRequired.Covers(m):
		return PendingEnrol, true
	}
	return "", false
}

// ErrPasskeyRequiredForCaller refuses requiring a passkey of the very member
// who asks for it while they hold none: whoever makes the rule can keep it.
var ErrPasskeyRequiredForCaller = apperrors.Invalid("passkey_required_for_caller",
	"this would require a passkey of you, and you hold none: register one first")
