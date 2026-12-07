package access

import (
	"crypto/sha256"
	"encoding/base64"
	"io"
	"time"

	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// PendingSignInID identifies a pending sign-in.
type PendingSignInID = id.Of[PendingSignIn]

// PendingCookieHash is the SHA-256 of a pending sign-in's cookie, the only
// form in which the cookie is stored.
type PendingCookieHash [sha256.Size]byte

const (
	// PendingSignInLifetime is how long a pending sign-in can be finished:
	// long enough to find a security key or a phone, short enough that a
	// browser left there does not keep the proof of a password.
	PendingSignInLifetime = 5 * time.Minute
	// MaxPendingSignInFailures is how many wrong answers end a pending
	// sign-in, whose password has to be given again.
	MaxPendingSignInFailures = 5
	// pendingSecretLength is the length of a pending sign-in's cookie, in
	// bytes.
	pendingSecretLength = 32
)

// PendingPurpose is what a pending sign-in waits for. One waiting for one
// thing is not finished with the other.
type PendingPurpose string

const (
	// PendingSecondFactor waits for the member to use a passkey they hold.
	PendingSecondFactor PendingPurpose = "second_factor"
	// PendingEnrol waits for the member to register their first passkey.
	PendingEnrol PendingPurpose = "enrol"
)

// PendingSource is how the member gave the password of a pending sign-in.
type PendingSource string

// The ways a password is given.
const (
	PendingFromSignIn     PendingSource = "sign_in"
	PendingFromReset      PendingSource = "reset"
	PendingFromInvitation PendingSource = "invitation"
)

// PendingSignIn is a sign-in whose password was right and whose passkey is
// still owed. It is bound by a cookie to the browser the password was given
// in, is used once, and allows nothing but finishing it.
type PendingSignIn struct {
	ID      PendingSignInID
	Member  MemberID
	Purpose PendingPurpose
	Source  PendingSource
	// CookieHash binds it to the browser.
	CookieHash PendingCookieHash
	// PasswordDigest is the SHA-256 of the stored hash of the password given.
	// A password changed or removed since has another, or none, so a sign-in
	// begun with the old one is not finished.
	PasswordDigest [sha256.Size]byte
	// Failures counts the wrong answers given.
	Failures  int
	CreatedAt time.Time
	ExpiresAt time.Time
}

// NewPendingSignInInput is what a pending sign-in begins with.
type NewPendingSignInInput struct {
	Member  MemberID
	Purpose PendingPurpose
	Source  PendingSource
	// PasswordHash is the stored hash of the password that proved right.
	PasswordHash string
	Now          time.Time
}

// NewPendingSignIn begins a pending sign-in and returns it with the value of
// the cookie that binds it to the browser: 32 bytes drawn from random, in
// unpadded base64url.
func NewPendingSignIn(pendingID PendingSignInID, in NewPendingSignInInput, random io.Reader) (PendingSignIn, secret.String) {
	raw := make([]byte, pendingSecretLength)
	if _, err := io.ReadFull(random, raw); err != nil {
		// The system's randomness never fails; an exhausted test source is
		// a programming error.
		panic("access: reading randomness: " + err.Error())
	}
	return PendingSignIn{
		ID: pendingID, Member: in.Member, Purpose: in.Purpose, Source: in.Source, CookieHash: sha256.Sum256(raw),
		PasswordDigest: sha256.Sum256([]byte(in.PasswordHash)), CreatedAt: in.Now, ExpiresAt: in.Now.Add(PendingSignInLifetime),
	}, secret.New(base64.RawURLEncoding.EncodeToString(raw))
}

// ParsePendingCookie returns the hash a pending sign-in's cookie is stored
// under; false for a value none was ever begun with, which needs no lookup.
func ParsePendingCookie(value string) (PendingCookieHash, bool) {
	raw, err := base64.RawURLEncoding.Strict().DecodeString(value)
	if err != nil || len(raw) != pendingSecretLength {
		return PendingCookieHash{}, false
	}
	return sha256.Sum256(raw), true
}

// Open reports whether p can still be finished at now: it has not expired,
// and fewer than MaxPendingSignInFailures wrong answers were given.
func (p PendingSignIn) Open(now time.Time) bool {
	return now.Before(p.ExpiresAt) && p.Failures < MaxPendingSignInFailures
}

// Stands reports whether what p proved and what it waits for still hold of
// holder, its member, whose stored password hash is passwordHash and who holds
// passkeys of them: they are active, the password is the one given, and they
// hold a passkey to confirm it with, or none yet when p registers their first.
// Enrolment trusts the password alone, so it never adds one beside another.
func (p PendingSignIn) Stands(holder Member, passwordHash string, passkeys int) bool {
	return holder.Status == MemberActive && sha256.Sum256([]byte(passwordHash)) == p.PasswordDigest &&
		(p.Purpose == PendingEnrol) == (passkeys == 0)
}

// ErrSignInExpired refuses finishing a sign-in the browser holds none of,
// whatever the reason: it was finished, took too long or too many wrong
// answers, was begun in another browser, or the member's password, status or
// passkeys changed since.
// What to do is the same.
var ErrSignInExpired = apperrors.Unauthenticated("sign_in_expired", "the sign-in has ended; start again with the password")
