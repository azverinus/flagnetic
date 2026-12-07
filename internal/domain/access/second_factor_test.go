package access_test

import (
	"bytes"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

func TestWhatAMemberOwesAfterTheirPassword(t *testing.T) {
	member, admin := access.Member{}, access.Member{InstanceAdmin: true}
	for name, tt := range map[string]struct {
		requirement access.PasskeyRequirement
		member      access.Member
		passkeys    int
		want        access.PendingPurpose
	}{
		"nothing required, none held":               {access.PasskeyRequiredOff, admin, 0, ""},
		"nothing required, one held":                {access.PasskeyRequiredOff, member, 1, access.PendingSecondFactor},
		"of instance admins, a member without":      {access.PasskeyRequiredInstanceAdmins, member, 0, ""},
		"of instance admins, a member with two":     {access.PasskeyRequiredInstanceAdmins, member, 2, access.PendingSecondFactor},
		"of instance admins, an admin without":      {access.PasskeyRequiredInstanceAdmins, admin, 0, access.PendingEnrol},
		"of instance admins, an admin with one":     {access.PasskeyRequiredInstanceAdmins, admin, 1, access.PendingSecondFactor},
		"of everyone, a member without":             {access.PasskeyRequiredEveryone, member, 0, access.PendingEnrol},
		"of everyone, an admin without":             {access.PasskeyRequiredEveryone, admin, 0, access.PendingEnrol},
		"of everyone, a member who holds a passkey": {access.PasskeyRequiredEveryone, member, 1, access.PendingSecondFactor},
	} {
		s := access.DefaultAuthSettings
		s.PasskeyRequired = tt.requirement
		if got, owed := s.OwedAfterPassword(tt.member, tt.passkeys); got != tt.want || owed != (tt.want != "") {
			t.Errorf("%s: owes %q, %t; want %q", name, got, owed, tt.want)
		}
	}
}

// pendingSignIn returns a pending sign-in begun at begun with the password
// stored as hash, and its cookie's value.
func pendingSignIn(begun time.Time, hash string) (access.PendingSignIn, string) {
	p, cookie := access.NewPendingSignIn(id.FromBytes[access.PendingSignIn]([16]byte{2}), access.NewPendingSignInInput{
		Member: id.FromBytes[access.Member]([16]byte{1}), Purpose: access.PendingEnrol, Source: access.PendingFromReset,
		PasswordHash: hash, Now: begun,
	}, bytes.NewReader(bytes.Repeat([]byte{7}, 32)))
	return p, cookie.Reveal()
}

func TestAPendingSignInBelongsToTheBrowserItsCookieIsIn(t *testing.T) {
	p, cookie := pendingSignIn(time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC), "argon")
	if p.Member != id.FromBytes[access.Member]([16]byte{1}) || p.Purpose != access.PendingEnrol || p.Source != access.PendingFromReset {
		t.Errorf("the pending sign-in = %+v, want the member's, to enrol after a reset", p)
	}
	if hash, ok := access.ParsePendingCookie(cookie); !ok || hash != p.CookieHash {
		t.Errorf("the cookie hashes to %x, %t; want %x", hash, ok, p.CookieHash)
	}
	for name, value := range map[string]string{"none": "", "no base64url": "***", "too short": "BwcHBw"} {
		if _, ok := access.ParsePendingCookie(value); ok {
			t.Errorf("a cookie that is %s was taken for a pending sign-in's", name)
		}
	}
}

func TestAPendingSignInEndsAfterFiveMinutesOrFiveWrongAnswers(t *testing.T) {
	begun := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	for name, tt := range map[string]struct {
		after    time.Duration
		failures int
		open     bool
	}{
		"at once":                     {0, 0, true},
		"just in time, four failures": {5*time.Minute - time.Nanosecond, 4, true},
		"five minutes later":          {5 * time.Minute, 0, false},
		"five failures":               {0, 5, false},
	} {
		p, _ := pendingSignIn(begun, "argon")
		p.Failures = tt.failures
		if got := p.Open(begun.Add(tt.after)); got != tt.open {
			t.Errorf("%s: open = %t, want %t", name, got, tt.open)
		}
	}
}

func TestAPendingSignInStandsWhileItsPasswordMemberAndPasskeysDo(t *testing.T) {
	p, _ := pendingSignIn(time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC), "argon")
	for name, tt := range map[string]struct {
		purpose  access.PendingPurpose
		status   access.MemberStatus
		hash     string
		passkeys int
		stands   bool
	}{
		"to enrol, as they were":            {access.PendingEnrol, access.MemberActive, "argon", 0, true},
		"to enrol, one registered since":    {access.PendingEnrol, access.MemberActive, "argon", 1, false},
		"to confirm, as they were":          {access.PendingSecondFactor, access.MemberActive, "argon", 2, true},
		"to confirm, all removed since":     {access.PendingSecondFactor, access.MemberActive, "argon", 0, false},
		"to confirm, another password":      {access.PendingSecondFactor, access.MemberActive, "other", 1, false},
		"to enrol, no password":             {access.PendingEnrol, access.MemberActive, "", 0, false},
		"to enrol, a deactivated member":    {access.PendingEnrol, access.MemberDeactivated, "argon", 0, false},
		"to confirm, a member invited anew": {access.PendingSecondFactor, access.MemberInvited, "argon", 1, false},
	} {
		p.Purpose = tt.purpose
		if got := p.Stands(access.Member{Status: tt.status}, tt.hash, tt.passkeys); got != tt.stands {
			t.Errorf("%s: stands = %t, want %t", name, got, tt.stands)
		}
	}
}

func TestAPendingSignInIsNeverBegunWithoutItsRandomness(t *testing.T) {
	defer func() {
		if recover() == nil {
			t.Error("a pending sign-in began with a cookie shorter than its random source owed")
		}
	}()
	access.NewPendingSignIn(id.FromBytes[access.PendingSignIn]([16]byte{2}), access.NewPendingSignInInput{}, bytes.NewReader(make([]byte, 31)))
}
