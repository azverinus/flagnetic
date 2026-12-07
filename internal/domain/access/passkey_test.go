package access_test

import (
	"bytes"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

func TestAPasskeyIsNamedByItsMemberOrAfterThePlatform(t *testing.T) {
	const (
		mac     = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
		iphone  = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
		ipad    = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/604.1"
		android = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36"
		windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
		chrome  = "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
		linux   = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"
	)
	for name, tt := range map[string]struct{ name, userAgent, want string }{
		"its member's name":       {"Work laptop", mac, "Work laptop"},
		"a name trimmed":          {"  YubiKey 5C \t", mac, "YubiKey 5C"},
		"the longest name":        {strings.Repeat("ю", 64), mac, strings.Repeat("ю", 64)},
		"macOS":                   {"", mac, "Passkey (macOS)"},
		"an iPhone":               {"", iphone, "Passkey (iPhone)"},
		"an iPad":                 {"", ipad, "Passkey (iPad)"},
		"Android":                 {"", android, "Passkey (Android)"},
		"Windows":                 {"", windows, "Passkey (Windows)"},
		"ChromeOS":                {"", chrome, "Passkey (ChromeOS)"},
		"Linux":                   {"", linux, "Passkey (Linux)"},
		"an unknown platform":     {"", "curl/8.7.1", "Passkey"},
		"no browser named at all": {"", "", "Passkey"},
	} {
		t.Run(name, func(t *testing.T) {
			var given *string
			if tt.name != "" {
				given = &tt.name
			}
			got, err := access.NewPasskeyName(given, tt.userAgent)
			if err != nil || got != tt.want {
				t.Errorf("NewPasskeyName = %q, %v; want %q", got, err, tt.want)
			}
		})
	}
}

func TestAPasskeyNameIsHeldToItsBounds(t *testing.T) {
	for name, tt := range map[string]struct{ given, code string }{
		"blank":              {" \t ", "invalid_name"},
		"empty":              {"", "invalid_name"},
		"over 64 characters": {strings.Repeat("ю", 65), "too_long"},
		"a line break in it": {"Work\nlaptop", "invalid_name"},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := access.PasskeyName(tt.given)
			e, ok := apperrors.From(err)
			if !ok || e.Kind != apperrors.KindInvalid || len(e.Violations) != 1 ||
				e.Violations[0].Pointer != "/name" || e.Violations[0].Code != tt.code {
				t.Errorf("PasskeyName(%q) = %v, want %s at /name", tt.given, err, tt.code)
			}
		})
	}
}

func TestAMemberHoldsTenPasskeysAtMost(t *testing.T) {
	if err := access.CheckPasskeyLimit(9); err != nil {
		t.Errorf("registering the tenth passkey = %v, want it allowed", err)
	}
	if err := access.CheckPasskeyLimit(10); !errors.Is(err, access.ErrPasskeyLimit) {
		t.Errorf("registering the eleventh passkey = %v, want passkey_limit", err)
	}
}

func TestAUseOfAPasskeyMovesItsCountAndRefusesACopy(t *testing.T) {
	at := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	for name, tt := range map[string]struct {
		synced       bool
		stored, seen uint32
		refused      bool
	}{
		"a device-bound count that grows":              {false, 4, 5, false},
		"a device-bound count that skips":              {false, 4, 90, false},
		"a device-bound authenticator without a count": {false, 0, 0, false},
		"a device-bound count that repeats":            {false, 4, 4, true},
		"a device-bound count that goes backwards":     {false, 4, 3, true},
		"a device-bound count that falls to zero":      {false, 4, 0, true},
		"a synced passkey's zero count":                {true, 0, 0, false},
		"a synced passkey's count that goes backwards": {true, 4, 0, false},
	} {
		t.Run(name, func(t *testing.T) {
			p := access.Passkey{PasskeyCredential: access.PasskeyCredential{SignCount: tt.stored, BackupEligible: tt.synced}}
			used, err := p.Used(access.PasskeyAssertion{SignCount: tt.seen, BackedUp: tt.synced}, at)
			if tt.refused {
				if !errors.Is(err, access.ErrPasskeyCopied) {
					t.Errorf("Used = %v, want it refused as a copy", err)
				}
				return
			}
			if err != nil || used.SignCount != tt.seen || used.BackedUp != tt.synced || used.LastUsedAt == nil || !used.LastUsedAt.Equal(at) {
				t.Errorf("Used = %+v, %v; want the count %d, used at %s", used, err, tt.seen, at)
			}
		})
	}
}

func TestACeremonyBelongsToTheBrowserItsCookieIsIn(t *testing.T) {
	begun := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	member := id.FromBytes[access.Member]([16]byte{1})
	random := bytes.NewReader(append(bytes.Repeat([]byte{7}, 32), bytes.Repeat([]byte{9}, 32)...))
	c, cookie := access.NewCeremony(id.FromBytes[access.Ceremony]([16]byte{2}), access.CeremonyRegister, member, begun, random)
	if c.Purpose != access.CeremonyRegister || c.Member != member || !c.ExpiresAt.Equal(begun.Add(5*time.Minute)) {
		t.Errorf("the ceremony = %+v, want one of the member to register for five minutes", c)
	}
	if !bytes.Equal(c.Challenge, bytes.Repeat([]byte{7}, 32)) {
		t.Errorf("the challenge = %x, want 32 bytes of the random source", c.Challenge)
	}
	hash, ok := access.ParseCeremonyCookie(cookie.Reveal())
	if !ok || hash != c.CookieHash {
		t.Errorf("the cookie hashes to %x, %t; want %x", hash, ok, c.CookieHash)
	}
	for name, value := range map[string]string{"none": "", "no base64url": "***", "too short": "BwcHBw"} {
		if _, ok := access.ParseCeremonyCookie(value); ok {
			t.Errorf("a cookie that is %s was taken for a ceremony's", name)
		}
	}
}

func TestACeremonyIsNeverBegunWithoutItsRandomness(t *testing.T) {
	defer func() {
		if recover() == nil {
			t.Error("a ceremony began with a challenge shorter than its random source owed")
		}
	}()
	access.NewCeremony(id.FromBytes[access.Ceremony]([16]byte{2}), access.CeremonyRegister, id.FromBytes[access.Member]([16]byte{1}),
		time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC), bytes.NewReader(make([]byte, 63)))
}

func TestRemovingAPasskeyKeepsAWayIn(t *testing.T) {
	at := time.Date(2026, 12, 6, 12, 0, 0, 0, time.UTC)
	for name, tt := range map[string]struct {
		methods access.AuthMethods
		others  int
		keeps   bool
	}{
		"a usable password":    {access.AuthMethods{Status: access.MemberActive, PasswordSetAt: &at}, 0, true},
		"a refused password":   {access.AuthMethods{Status: access.MemberActive, PasswordSetAt: &at, PasswordRefused: true}, 0, false},
		"another passkey":      {access.AuthMethods{Status: access.MemberActive, Passkeys: 2}, 1, true},
		"a refused passkey":    {access.AuthMethods{Status: access.MemberActive, Passkeys: 2, PasskeysRefused: true}, 1, false},
		"nothing else":         {access.AuthMethods{Status: access.MemberActive, Passkeys: 1}, 0, false},
		"a deactivated member": {access.AuthMethods{Status: access.MemberDeactivated}, 0, true},
	} {
		t.Run(name, func(t *testing.T) {
			if got := tt.methods.KeepsWayInWithPasskeys(tt.others); got != tt.keeps {
				t.Errorf("KeepsWayInWithPasskeys(%d) = %t, want %t", tt.others, got, tt.keeps)
			}
		})
	}
}
