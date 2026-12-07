package access

import (
	"crypto/sha256"
	"encoding/base64"
	"io"
	"time"

	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// CeremonyID identifies a ceremony.
type CeremonyID = id.Of[Ceremony]

// CeremonyCookieHash is the SHA-256 of a ceremony's cookie, the only form in
// which the cookie is stored.
type CeremonyCookieHash [sha256.Size]byte

// CeremonyLifetime is how long a ceremony can be finished: long enough to
// find a security key or a phone, short enough that a challenge left behind
// is worthless soon.
const CeremonyLifetime = 5 * time.Minute

// ceremonySecretLength is the length of a ceremony's challenge and of its
// cookie, in bytes.
const ceremonySecretLength = 32

// CeremonyPurpose is what a ceremony is for. One begun for one purpose
// finishes no other.
type CeremonyPurpose string

const (
	// CeremonyRegister registers a passkey of the member signed in.
	CeremonyRegister CeremonyPurpose = "register"
	// CeremonyReauthenticate has the member signed in prove again who they
	// are.
	CeremonyReauthenticate CeremonyPurpose = "reauthenticate"
	// CeremonySignIn signs in whoever the passkey used belongs to, so it has
	// no member.
	CeremonySignIn CeremonyPurpose = "sign_in"
	// CeremonyInvitation accepts a member's invitation by creating a passkey.
	CeremonyInvitation CeremonyPurpose = "invitation"
	// CeremonySecondFactor confirms the password of a pending sign-in with a
	// passkey of its member.
	CeremonySecondFactor CeremonyPurpose = "second_factor"
	// CeremonyEnrol registers the first passkey of a pending sign-in's
	// member.
	CeremonyEnrol CeremonyPurpose = "enrol"
)

// Ceremony is one exchange with an authenticator, from the options the
// browser is given to the answer it brings back: the challenge the
// authenticator signs, bound to the browser by a cookie and used once.
type Ceremony struct {
	ID        CeremonyID
	Challenge []byte
	Purpose   CeremonyPurpose
	// Member is whose ceremony it is, zero while who answers is not known.
	Member     MemberID
	CookieHash CeremonyCookieHash
	CreatedAt  time.Time
	ExpiresAt  time.Time
}

// NewCeremony begins a ceremony of member and returns it with the value of
// the cookie that binds it to the browser, in unpadded base64url. The
// challenge and the cookie are 32 bytes each, drawn from random.
func NewCeremony(ceremonyID CeremonyID, purpose CeremonyPurpose, member MemberID, now time.Time, random io.Reader) (Ceremony, secret.String) {
	raw := make([]byte, 2*ceremonySecretLength)
	if _, err := io.ReadFull(random, raw); err != nil {
		// The system's randomness never fails; an exhausted test source is
		// a programming error.
		panic("access: reading randomness: " + err.Error())
	}
	challenge, cookie := raw[:ceremonySecretLength:ceremonySecretLength], raw[ceremonySecretLength:]
	return Ceremony{
		ID: ceremonyID, Challenge: challenge, Purpose: purpose, Member: member, CookieHash: sha256.Sum256(cookie),
		CreatedAt: now, ExpiresAt: now.Add(CeremonyLifetime),
	}, secret.New(base64.RawURLEncoding.EncodeToString(cookie))
}

// ParseCeremonyCookie returns the hash a ceremony's cookie is stored under;
// false for a value no ceremony was ever begun with, which needs no lookup.
func ParseCeremonyCookie(value string) (CeremonyCookieHash, bool) {
	raw, err := base64.RawURLEncoding.Strict().DecodeString(value)
	if err != nil || len(raw) != ceremonySecretLength {
		return CeremonyCookieHash{}, false
	}
	return sha256.Sum256(raw), true
}
