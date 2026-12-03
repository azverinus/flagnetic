package access_test

import (
	"bytes"
	"context"
	"crypto/rand"
	"log/slog"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/sync/semaphore"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	appgovernance "github.com/azverinus/flagnetic/internal/app/governance"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/infra/out/password"
	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	pggovernance "github.com/azverinus/flagnetic/internal/infra/out/postgres/governance"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// countingVerifier counts the passwords it verifies.
type countingVerifier struct {
	*password.Hasher
	verified atomic.Int32
}

func (v *countingVerifier) Verify(ctx context.Context, p secret.String, encoded string) (bool, bool, error) {
	v.verified.Add(1)
	return v.Hasher.Verify(ctx, p, encoded)
}

func newSignIn(t *testing.T, hasher appaccess.PasswordVerifier) *appaccess.SignIn {
	t.Helper()
	return newSignInAt(t, clock.System{}, hasher)
}

// newSignInAt returns the handler reading the time from c.
func newSignInAt(t *testing.T, c clock.Clock, hasher appaccess.PasswordVerifier) *appaccess.SignIn {
	t.Helper()
	pool := testkit.Pool(t)
	return appaccess.NewSignIn(appaccess.SignInDeps{
		Tx: postgres.NewTransactor(pool), Store: pgaccess.NewStore(pool), Settings: pgaccess.NewStore(pool), Hasher: hasher, Audit: testkit.Record(pool),
		Clock: c, IDs: id.NewSource(c), Random: rand.Reader, Key: bytes.Repeat([]byte{1}, 32),
	})
}

// anAddress returns an address no other test of the run signs in from.
func anAddress() netip.Addr {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[0], b[1] = 0x20, 0x01
	return netip.AddrFrom16(b)
}

func codeOf(err error) string {
	if e, ok := apperrors.From(err); ok {
		return e.Code
	}
	return ""
}

// wantParallelWrongSignInsLocked makes 24 wrong sign-ins on m's email at
// once through h, each from the address from gives it, and fails unless
// about one verification past the threshold was made: each attempt reserves
// its failure first.
func wantParallelWrongSignInsLocked(t *testing.T, h *appaccess.SignIn, v *countingVerifier, m testkit.Member, from func() netip.Addr) {
	t.Helper()
	v.verified.Store(0)
	const attempts = 24
	codes := make([]string, attempts)
	var wg sync.WaitGroup
	for i := range attempts {
		wg.Go(func() {
			_, err := h.Handle(t.Context(), appaccess.SignInCommand{Email: m.Email, Password: secret.New("not-the-password-9"), ClientIP: from()})
			codes[i] = codeOf(err)
		})
	}
	wg.Wait()
	locked := 0
	for _, c := range codes {
		if c == "locked" {
			locked++
		}
	}
	if n := v.verified.Load(); n > access.LockoutThreshold+1 || locked < attempts-access.LockoutThreshold-1 {
		t.Errorf("%d verifications and %d attempts locked of %d, want at most %d verified: each attempt reserves its failure first",
			n, locked, attempts, access.LockoutThreshold+1)
	}
}

func TestParallelWrongSignInsLockAfterAboutOneVerificationPastTheThreshold(t *testing.T) {
	v := &countingVerifier{Hasher: password.NewBoundedHasher(password.DefaultParams, semaphore.NewWeighted(4), password.SlotWait)}
	wantParallelWrongSignInsLocked(t, newSignIn(t, v), v, testkit.NewMember(t, testkit.Pool(t)), anAddress)
}

func TestParallelWrongSignInsFromOneSourceLockAfterAboutOneVerificationPastTheThreshold(t *testing.T) {
	// Attempts from one source wait on each other's count of it, each
	// beginning before the one it waits on counted the email's first
	// failure: the lock they meet is still the one their failures were
	// judged against.
	v := &countingVerifier{Hasher: password.NewBoundedHasher(password.DefaultParams, semaphore.NewWeighted(4), password.SlotWait)}
	there := anAddress()
	wantParallelWrongSignInsLocked(t, newSignIn(t, v), v, testkit.NewMember(t, testkit.Pool(t)), func() netip.Addr { return there })
}

func TestParallelWrongSignInsFromAKnownSourceLockAfterAboutOneVerificationPastTheThreshold(t *testing.T) {
	v := &countingVerifier{Hasher: password.NewBoundedHasher(password.DefaultParams, semaphore.NewWeighted(4), password.SlotWait)}
	h := newSignIn(t, v)
	m := testkit.NewMember(t, testkit.Pool(t))
	home := anAddress()
	if _, err := h.Handle(t.Context(), appaccess.SignInCommand{Email: m.Email, Password: secret.New(m.Password), ClientIP: home}); err != nil {
		t.Fatal(err)
	}
	wantParallelWrongSignInsLocked(t, h, v, m, func() netip.Addr { return home })
}

func TestEverySlotHeldAnswersBusyAndRefusedAttemptsTakeNoSlot(t *testing.T) {
	const wait = 200 * time.Millisecond
	slots := semaphore.NewWeighted(2)
	hasher := password.NewBoundedHasher(password.DefaultParams, slots, wait)
	h := newSignIn(t, hasher)
	m := testkit.NewMember(t, testkit.Pool(t))
	from := anAddress()
	attempt := func(email, pw string, ip netip.Addr) (string, time.Duration) {
		start := time.Now()
		_, err := h.Handle(t.Context(), appaccess.SignInCommand{Email: email, Password: secret.New(pw), ClientIP: ip})
		return codeOf(err), time.Since(start)
	}

	// An email locked and a source throttled by failures counted while the
	// slots were free, as an attacker's would be.
	locked := "nobody-" + m.Email
	for range 5 {
		attempt(locked, "not-the-password-9", from)
	}
	throttled := anAddress()
	for i := range access.SourceFailureLimit {
		attempt("spray-"+string(rune('a'+i%26))+m.Email, "not-the-password-9", throttled)
	}

	// The test holds every slot, as hashes running for other sign-ins would.
	if err := slots.Acquire(t.Context(), 2); err != nil {
		t.Fatal(err)
	}
	for range 6 {
		if code, took := attempt(m.Email, "not-the-password-9", from); code != "busy" || took < wait {
			t.Fatalf("with every slot held: %s after %v, want busy after the wait", code, took)
		}
	}
	// An oversized password is verified as a placeholder, so it takes a slot
	// as any other does, and is as slow to refuse.
	if code, took := attempt(m.Email, strings.Repeat("x", 129), from); code != "busy" || took < wait {
		t.Errorf("an oversized password with every slot held: %s after %v, want busy after the wait", code, took)
	}
	if code, took := attempt(locked, "not-the-password-9", from); code != "locked" || took >= wait {
		t.Errorf("a locked email with every slot held: %s after %v, want locked at once", code, took)
	}
	if code, took := attempt(m.Email, m.Password, throttled); code != "rate_limited" || took >= wait {
		t.Errorf("a throttled source with every slot held: %s after %v, want rate_limited at once", code, took)
	}

	slots.Release(2)
	// The busy attempts were no guesses: they counted nothing.
	if code, _ := attempt(m.Email, "not-the-password-9", from); code != "invalid_credentials" {
		t.Errorf("a wrong password once slots are free: %s, want invalid_credentials, not locked by the busy attempts", code)
	}
	if code, _ := attempt(m.Email, m.Password, from); code != "" {
		t.Errorf("the right password once slots are free: %s, want signed in", code)
	}
}

// busyRehash verifies passwords as its hasher does but finds every stored
// hash outdated, and finds no slot to rehash one.
type busyRehash struct{ *password.Hasher }

func (b busyRehash) Verify(ctx context.Context, p secret.String, encoded string) (bool, bool, error) {
	ok, _, err := b.Hasher.Verify(ctx, p, encoded)
	return ok, true, err
}

func (busyRehash) Hash(context.Context, secret.String) (string, error) { return "", password.ErrBusy }

func TestARightPasswordNeverCountsAsAFailure(t *testing.T) {
	m := testkit.NewMember(t, testkit.Pool(t))
	from := anAddress()
	busy := newSignIn(t, busyRehash{password.NewHasher(password.DefaultParams)})
	for i := range access.LockoutThreshold + 1 {
		_, err := busy.Handle(t.Context(), appaccess.SignInCommand{Email: m.Email, Password: secret.New(m.Password), ClientIP: from})
		if codeOf(err) != "busy" {
			t.Fatalf("attempt %d with the right password and no slot to rehash: %v, want busy", i+1, err)
		}
	}
	h := newSignIn(t, password.NewHasher(password.DefaultParams))
	if _, err := h.Handle(t.Context(), appaccess.SignInCommand{Email: m.Email, Password: secret.New(m.Password), ClientIP: from}); err != nil {
		t.Errorf("the right password once a rehash can run: %v, want signed in: the right password counted no failure", err)
	}
}

// busyVerify finds no slot to verify any password.
type busyVerify struct{ *password.Hasher }

func (busyVerify) Verify(context.Context, secret.String, string) (bool, bool, error) {
	return false, false, password.ErrBusy
}

func TestABusyAttemptLiftsTheLockItStarted(t *testing.T) {
	c := testkit.Clock()
	m := testkit.NewMember(t, testkit.Pool(t))
	from := anAddress()
	attempt := func(h *appaccess.SignIn) string {
		_, err := h.Handle(t.Context(), appaccess.SignInCommand{Email: m.Email, Password: secret.New("not-the-password-9"), ClientIP: from})
		return codeOf(err)
	}
	free, busy := newSignInAt(t, c, password.NewHasher(password.DefaultParams)), newSignInAt(t, c, busyVerify{})
	for range access.LockoutThreshold {
		attempt(free)
	}
	c.Advance(access.LockoutWindow(access.LockoutThreshold) + time.Second)
	if code := attempt(busy); code != "busy" {
		t.Fatalf("an attempt with no slot after the lock ended: %s, want busy", code)
	}
	if code := attempt(free); code != "invalid_credentials" {
		t.Errorf("a wrong password after the busy attempt: %s, want invalid_credentials: the busy attempt guessed nothing and locked nothing", code)
	}
}

func TestARefusedAttemptCostsItsSourceNothing(t *testing.T) {
	h := newSignIn(t, password.NewHasher(password.DefaultParams))
	m := testkit.NewMember(t, testkit.Pool(t))
	from := anAddress()
	attempt := func(email string) string {
		_, err := h.Handle(t.Context(), appaccess.SignInCommand{Email: email, Password: secret.New("not-the-password-9"), ClientIP: from})
		return codeOf(err)
	}
	for range access.LockoutThreshold {
		attempt(m.Email)
	}
	for i := range access.SourceFailureLimit {
		if code := attempt(m.Email); code != "locked" {
			t.Fatalf("attempt %d on the locked email: %s, want locked", i+1, code)
		}
	}
	if code := attempt("nobody-" + m.Email); code != "invalid_credentials" {
		t.Errorf("a wrong password on another email after %d locked refusals: %s, want invalid_credentials: a refusal checked no password and is no failure of its source",
			access.SourceFailureLimit, code)
	}
}

// heldVerify verifies passwords as its hasher does, but holds the first
// verification until released, so the test can change the password while
// the sign-in has verified the old one and not yet opened its session.
type heldVerify struct {
	*password.Hasher
	verified chan struct{}
	release  chan struct{}
	once     sync.Once
}

func (v *heldVerify) Verify(ctx context.Context, p secret.String, encoded string) (bool, bool, error) {
	ok, outdated, err := v.Hasher.Verify(ctx, p, encoded)
	v.once.Do(func() {
		close(v.verified)
		<-v.release
	})
	return ok, outdated, err
}

func TestAPasswordChangedAfterItWasVerifiedOpensNoSession(t *testing.T) {
	pool := testkit.Pool(t)
	m := testkit.NewMember(t, pool)
	// A verifier whose parameters are not the ones the member's hash was made
	// under, so the sign-in rehashes the password it verified.
	outdated := password.DefaultParams
	outdated.Time++
	v := &heldVerify{Hasher: password.NewHasher(outdated), verified: make(chan struct{}), release: make(chan struct{})}
	held := newSignIn(t, v)
	result := make(chan error, 1)
	go func() {
		_, err := held.Handle(t.Context(), appaccess.SignInCommand{Email: m.Email, Password: secret.New(m.Password), ClientIP: anAddress()})
		result <- err
	}()
	<-v.verified
	const changed = "harbor-maple-signal-4410"
	testkit.RecordSecret(changed)
	hash, err := password.NewHasher(password.DefaultParams).Hash(t.Context(), secret.New(changed))
	if err != nil {
		t.Fatal(err)
	}
	if err := pgaccess.NewStore(pool).SetPasswordHash(t.Context(), m.ID, hash, time.Now()); err != nil {
		t.Fatal(err)
	}
	close(v.release)
	if err := <-result; codeOf(err) != "invalid_credentials" {
		t.Errorf("the sign-in whose password changed after it was verified: %v, want invalid_credentials", err)
	}
	h := newSignIn(t, password.NewHasher(password.DefaultParams))
	from := anAddress()
	if _, err := h.Handle(t.Context(), appaccess.SignInCommand{Email: m.Email, Password: secret.New(m.Password), ClientIP: from}); codeOf(err) != "invalid_credentials" {
		t.Errorf("the old password after the change: %v, want invalid_credentials", err)
	}
	if _, err := h.Handle(t.Context(), appaccess.SignInCommand{Email: m.Email, Password: secret.New(changed), ClientIP: from}); err != nil {
		t.Errorf("the new password after the change: %v, want signed in: the rehash of the old password never replaced it", err)
	}
}

func TestEverySignInFailureVerifiesOnePasswordWhoseEmailAndLengthItDoesNotShow(t *testing.T) {
	v := &countingVerifier{Hasher: password.NewHasher(password.DefaultParams)}
	h := newSignIn(t, v)
	m := testkit.NewMember(t, testkit.Pool(t))
	cases := map[string]appaccess.SignInCommand{
		"an unknown email":                  {Email: "nobody-" + m.Email, Password: secret.New("not-the-password-9")},
		"a known member's wrong password":   {Email: m.Email, Password: secret.New("not-the-password-9")},
		"a known member's 129 characters":   {Email: m.Email, Password: secret.New(strings.Repeat("x", access.MaxPasswordLength+1))},
		"an unknown email's 129 characters": {Email: "nobody-" + m.Email, Password: secret.New(strings.Repeat("x", access.MaxPasswordLength+1))},
	}
	for name, cmd := range cases {
		cmd.ClientIP = anAddress()
		v.verified.Store(0)
		if _, err := h.Handle(t.Context(), cmd); codeOf(err) != "invalid_credentials" {
			t.Errorf("%s: %v, want invalid_credentials", name, err)
		}
		if n := v.verified.Load(); n != 1 {
			t.Errorf("%s: %d verifications, want 1", name, n)
		}
	}
}

func TestAnOverLongPasswordOpensNoSessionForAMemberWhosePasswordIsThePlaceholder(t *testing.T) {
	// The placeholder an over-long password is verified as is the longest a
	// password may be: it must open no session for a member whose password
	// that is.
	pool := testkit.Pool(t)
	placeholder := strings.Repeat("x", access.MaxPasswordLength)
	testkit.RecordSecret(placeholder)
	hash, err := password.NewHasher(password.DefaultParams).Hash(t.Context(), secret.New(placeholder))
	if err != nil {
		t.Fatal(err)
	}
	m := testkit.NewMember(t, pool)
	if err = pgaccess.NewStore(pool).SetPasswordHash(t.Context(), m.ID, hash, time.Now()); err != nil {
		t.Fatal(err)
	}
	h := newSignIn(t, password.NewHasher(password.DefaultParams))
	_, err = h.Handle(t.Context(), appaccess.SignInCommand{Email: m.Email, Password: secret.New(placeholder + "y"), ClientIP: anAddress()})
	if codeOf(err) != "invalid_credentials" {
		t.Errorf("a password one character past the placeholder: %v, want invalid_credentials", err)
	}
	if _, err = h.Handle(t.Context(), appaccess.SignInCommand{Email: m.Email, Password: secret.New(placeholder), ClientIP: anAddress()}); err != nil {
		t.Errorf("the member's own password of the longest length: %v, want it signed in", err)
	}
}

// failuresOf returns the auth.sign_in_failed entries of member.
func failuresOf(t *testing.T, m testkit.Member) []governance.Entry {
	t.Helper()
	entries, err := pggovernance.NewAuditLog(testkit.Pool(t)).Entries(t.Context(),
		appgovernance.AuditFilter{Actions: []string{"auth.sign_in_failed"}, EntityID: m.ID.String()}, governance.EntryID{}, 10)
	if err != nil {
		t.Fatal(err)
	}
	return entries
}

func TestAFailedSignInIsRecordedAfterItsAnswerOrBeforeItWhenTheBackgroundIsFull(t *testing.T) {
	pool := testkit.Pool(t)
	c := clock.System{}
	bg := appaccess.NewBackground(slog.New(slog.DiscardHandler), appaccess.WithBackgroundLimit(1))
	h := appaccess.NewSignIn(appaccess.SignInDeps{
		Tx: postgres.NewTransactor(pool), Store: pgaccess.NewStore(pool), Settings: pgaccess.NewStore(pool),
		Hasher: password.NewHasher(password.DefaultParams), Audit: testkit.Record(pool), Clock: c, IDs: id.NewSource(c),
		Random: rand.Reader, Key: bytes.Repeat([]byte{1}, 32), Background: bg,
	})
	wrong := func(m testkit.Member) {
		t.Helper()
		_, err := h.Handle(t.Context(), appaccess.SignInCommand{Email: m.Email, Password: secret.New("not-the-password-9"), ClientIP: anAddress()})
		if codeOf(err) != "invalid_credentials" {
			t.Fatalf("a wrong password: %v, want invalid_credentials", err)
		}
	}

	afterAnswer := testkit.NewMember(t, pool)
	wrong(afterAnswer)
	bg.Wait(t.Context())
	if n := len(failuresOf(t, afterAnswer)); n != 1 {
		t.Errorf("%d failures recorded once the background work ended, want 1", n)
	}

	// Other work holds the only room, so the record is written before the
	// answer instead of being dropped.
	release := make(chan struct{})
	if !bg.Go(t.Context(), "holding", time.Minute, func(context.Context) { <-release }) {
		t.Fatal("the background refused the work holding it")
	}
	full := testkit.NewMember(t, pool)
	wrong(full)
	got := len(failuresOf(t, full))
	close(release)
	bg.Wait(t.Context())
	if got != 1 {
		t.Errorf("%d failures recorded when the answer came with the background full, want 1", got)
	}
}
