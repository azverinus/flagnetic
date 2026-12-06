package access

import (
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// PasskeyID identifies a passkey.
type PasskeyID = id.Of[Passkey]

const (
	// MaxPasskeys is how many passkeys a member holds at most: enough for
	// every device and a spare key, few enough that a browser is sent a short
	// list and the member recognises each.
	MaxPasskeys = 10
	// maxPasskeyName is how many characters a passkey's name has at most.
	maxPasskeyName = 64
)

// The refusals of passkeys.
var (
	// ErrPasskeysUnavailable refuses every operation on passkeys while the
	// instance has no public address a passkey could be bound to.
	ErrPasskeysUnavailable = apperrors.Conflict("passkeys_unavailable",
		"passkeys need FLAGNETIC_BASE_URL set to an address with a domain name, which they are bound to")
	// ErrPasskeyLimit refuses a passkey over the most a member holds.
	ErrPasskeyLimit = apperrors.Conflict("passkey_limit", "a member holds at most 10 passkeys; remove one first").
			WithExtension("limit", MaxPasskeys)
	// ErrPasskeyCopied refuses a use of a passkey bound to one device whose
	// signature count did not grow: a copy of it was used meanwhile, or is
	// being used now.
	ErrPasskeyCopied = errors.New("access: the signature count of a device-bound passkey did not grow")
)

// PasskeyCredential is what an authenticator hands over when it creates a
// passkey.
type PasskeyCredential struct {
	// CredentialID is the identifier the authenticator gave the passkey,
	// unique across the instance.
	CredentialID []byte
	// PublicKey is the passkey's public key, as a COSE key.
	PublicKey []byte
	// SignCount is how many signatures the authenticator counted when the
	// passkey was last used, 0 from one that does not count.
	SignCount uint32
	// Transports are the ways a browser may reach the authenticator.
	Transports []string
	// AAGUID names the authenticator's model, zero when it does not say.
	AAGUID [16]byte
	// BackupEligible is whether the passkey may be synced between devices;
	// it never changes.
	BackupEligible bool
	// BackedUp is whether it was synced when last used.
	BackedUp bool
}

// Passkey is a credential a member holds on a device or in a password
// manager, which signs a challenge once the device verified who uses it. The
// instance keeps its public key alone.
type Passkey struct {
	PasskeyCredential
	ID     PasskeyID
	Member MemberID
	// Name is how its member tells it apart.
	Name      string
	CreatedAt time.Time
	// LastUsedAt is when it last proved who its member is, nil when it never
	// did since it was registered.
	LastUsedAt *time.Time
}

// PasskeyAssertion is what a verified use of a passkey says of it.
type PasskeyAssertion struct {
	// CredentialID is the passkey's, as PasskeyCredential has it.
	CredentialID []byte
	SignCount    uint32
	BackedUp     bool
}

// DeviceBound reports whether the passkey never leaves the device it was
// created on.
func (p Passkey) DeviceBound() bool { return !p.BackupEligible }

// Used returns p as the verified use a at at leaves it. The count of
// signatures of a device-bound passkey grows with each use, unless its
// authenticator keeps none and always says 0: one that did not grow is
// refused ErrPasskeyCopied. A synced passkey is used from several devices
// that share no count, so its count says nothing.
func (p Passkey) Used(a PasskeyAssertion, at time.Time) (Passkey, error) {
	if p.DeviceBound() && (p.SignCount != 0 || a.SignCount != 0) && a.SignCount <= p.SignCount {
		return Passkey{}, ErrPasskeyCopied
	}
	p.SignCount, p.BackedUp, p.LastUsedAt = a.SignCount, a.BackedUp, &at
	return p, nil
}

// CheckPasskeyLimit refuses, with ErrPasskeyLimit, one more passkey to a
// member who holds held.
func CheckPasskeyLimit(held int) error {
	if held >= MaxPasskeys {
		return ErrPasskeyLimit
	}
	return nil
}

// PasskeyName returns a passkey's name trimmed, refusing one that is blank,
// longer than 64 characters or not one line: a mail names it.
func PasskeyName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" || strings.ContainsFunc(name, unicode.IsControl) {
		return "", invalidPasskey(apperrors.Violation{
			Pointer: "/name", Code: "invalid_name", Detail: "a passkey's name is one line and not blank",
		})
	}
	if utf8.RuneCountInString(name) > maxPasskeyName {
		return "", invalidPasskey(apperrors.Violation{
			Pointer: "/name", Code: "too_long", Detail: "a passkey's name has at most 64 characters",
			Params: map[string]any{"max": maxPasskeyName},
		})
	}
	return name, nil
}

func invalidPasskey(v apperrors.Violation) error {
	return apperrors.Invalid("invalid_passkey", "the passkey is not valid", v)
}

// NewPasskeyName returns the name of a passkey being registered: the one
// given, held to PasskeyName, or without one "Passkey" and the platform
// userAgent names.
func NewPasskeyName(given *string, userAgent string) (string, error) {
	if given != nil {
		return PasskeyName(*given)
	}
	if platform := platformOf(userAgent); platform != "" {
		return "Passkey (" + platform + ")", nil
	}
	return "Passkey", nil
}

// platformOf returns the platform a browser's user agent names, "" for one it
// does not. The order matters: a phone's user agent also names the desktop
// system it resembles.
func platformOf(userAgent string) string {
	for _, p := range []struct{ token, name string }{
		{"iPhone", "iPhone"},
		{"iPad", "iPad"},
		{"Android", "Android"},
		{"Windows", "Windows"},
		{"Macintosh", "macOS"},
		{"CrOS", "ChromeOS"},
		{"Linux", "Linux"},
	} {
		if strings.Contains(userAgent, p.token) {
			return p.name
		}
	}
	return ""
}
