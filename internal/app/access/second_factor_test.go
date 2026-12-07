package access_test

import (
	"crypto/rand"
	"testing"
	"time"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/infra/out/password"
	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
	"github.com/azverinus/flagnetic/internal/testkit"
)

func TestASecondFactorHeldWhileWhatItConfirmsChangesOpensNoSession(t *testing.T) {
	store := func(t *testing.T) *pgaccess.Store { t.Helper(); return pgaccess.NewStore(testkit.Pool(t)) }
	for name, tt := range map[string]struct {
		meanwhile func(t *testing.T, h passkeyHolder, p access.Passkey)
		want      string
	}{
		"nothing changes": {func(*testing.T, passkeyHolder, access.Passkey) {}, ""},
		"the password is changed": {func(t *testing.T, h passkeyHolder, _ access.Passkey) {
			t.Helper()
			const changed = "harbor-maple-signal-4410"
			testkit.RecordSecret(changed)
			hash, err := password.NewHasher(password.DefaultParams).Hash(t.Context(), secret.New(changed))
			if err != nil {
				t.Fatal(err)
			}
			if err := store(t).SetPasswordHash(t.Context(), h.member.ID, hash, time.Now()); err != nil {
				t.Fatal(err)
			}
		}, "sign_in_expired"},
		"the member is deactivated": {func(t *testing.T, h passkeyHolder, _ access.Passkey) {
			t.Helper()
			deactivate(t, h.member)
		}, "sign_in_expired"},
		"the passkey is removed": {func(t *testing.T, _ passkeyHolder, p access.Passkey) {
			t.Helper()
			if err := store(t).DeletePasskey(t.Context(), p.ID); err != nil {
				t.Fatal(err)
			}
		}, "sign_in_expired"},
		"local login is switched off": {func(t *testing.T, _ passkeyHolder, _ access.Passkey) {
			t.Helper()
			closeLocalLogin(t)
		}, "local_login_disabled"},
		"passkeys are switched off": {func(t *testing.T, _ passkeyHolder, _ access.Passkey) {
			t.Helper()
			switchPasskeysOff(t)
		}, "sign_in_expired"},
	} {
		t.Run(name, func(t *testing.T) {
			h := newPasskeyHolder(t)
			p, err := h.register(t, func() {})
			if err != nil {
				t.Fatal(err)
			}
			given, err := newSignIn(t, password.NewHasher(password.DefaultParams)).Handle(t.Context(),
				appaccess.SignInCommand{Email: h.member.Email, Password: secret.New(h.member.Password), ClientIP: anAddress()})
			if err != nil || given.Pending == nil || given.Pending.Purpose != access.PendingSecondFactor {
				t.Fatalf("the password of a member who holds a passkey = %+v, %v; want a pending sign-in", given, err)
			}
			testkit.RecordSecret(given.Pending.Cookie.Reveal())
			pool, c := testkit.Pool(t), clock.System{}
			d := appaccess.SecondFactorDeps{
				Passkeys: appaccess.PasskeyDeps{
					Tx: postgres.NewTransactor(pool), Store: store(t), Settings: store(t), WebAuthn: protocolHeld(t, func() { tt.meanwhile(t, h, p) }),
					Audit: testkit.Record(pool), Clock: c, IDs: id.NewSource(c), Random: rand.Reader,
				},
				Store: store(t), Settings: store(t), Key: make([]byte, 32), Logger: testkit.NewLogSink().Logger(),
			}
			pending := given.Pending.Cookie.Reveal()
			begun, err := appaccess.NewBeginSecondFactor(d).Handle(t.Context(), pending)
			if err != nil {
				t.Fatal(err)
			}
			before := len(liveSessionsOf(t, access.Member{ID: h.member.ID, Status: access.MemberActive}))
			_, err = appaccess.NewConfirmSecondFactor(d).Handle(t.Context(), appaccess.ConfirmSecondFactorCommand{
				Pending: pending, Cookie: begun.Cookie.Reveal(), Credential: h.device.Get(t, begun.Options), ClientIP: anAddress(),
			})
			if codeOf(err) != tt.want {
				t.Errorf("the second factor held meanwhile = %v, want %q", err, tt.want)
			}
			if opened := len(liveSessionsOf(t, access.Member{ID: h.member.ID, Status: access.MemberActive})) - before; tt.want != "" && opened > 0 {
				t.Errorf("%d sessions opened, want none", opened)
			}
		})
	}
}

func TestAnEnrolmentHeldWhileWhatItTrustsChangesRegistersNothing(t *testing.T) {
	for name, tt := range map[string]struct {
		// meanwhile returns how many passkeys the member then holds.
		meanwhile func(t *testing.T, h passkeyHolder) int
		want      string
	}{
		"nothing changes": {func(*testing.T, passkeyHolder) int { return 1 }, ""},
		"the member registers a passkey": {func(t *testing.T, h passkeyHolder) int {
			t.Helper()
			if _, err := h.register(t, func() {}); err != nil {
				t.Fatal(err)
			}
			return 1
		}, "sign_in_expired"},
		"the password is removed": {func(t *testing.T, h passkeyHolder) int {
			t.Helper()
			if err := pgaccess.NewStore(testkit.Pool(t)).ClearPasswordHash(t.Context(), h.member.ID, time.Now()); err != nil {
				t.Fatal(err)
			}
			return 0
		}, "sign_in_expired"},
		"passkeys are switched off": {func(t *testing.T, _ passkeyHolder) int {
			t.Helper()
			switchPasskeysOff(t)
			return 0
		}, "sign_in_expired"},
	} {
		t.Run(name, func(t *testing.T) {
			h, pool, c := newPasskeyHolder(t), testkit.Pool(t), clock.System{}
			store, ids := pgaccess.NewStore(pool), id.NewSource(c)
			pending, cookie := access.NewPendingSignIn(id.New[access.PendingSignIn](ids), access.NewPendingSignInInput{
				Member: h.member.ID, Purpose: access.PendingEnrol, Source: access.PendingFromSignIn, Now: c.Now(),
			}, rand.Reader)
			testkit.RecordSecret(cookie.Reveal())
			if err := store.CreatePendingSignIn(t.Context(), pending); err != nil {
				t.Fatal(err)
			}
			holds := 0
			d := appaccess.SecondFactorDeps{
				Passkeys: appaccess.PasskeyDeps{
					Tx: postgres.NewTransactor(pool), Store: store, Settings: store, WebAuthn: protocolHeld(t, func() { holds = tt.meanwhile(t, h) }),
					Mail: appaccess.NewPasskeyMailer(nil, store), Audit: testkit.Record(pool), Clock: c, IDs: ids, Random: rand.Reader,
				},
				Store: store, Settings: store, Key: make([]byte, 32), Logger: testkit.NewLogSink().Logger(),
			}
			begun, err := appaccess.NewBeginPasskeyEnrolment(d).Handle(t.Context(), cookie.Reveal())
			if err != nil {
				t.Fatal(err)
			}
			res, err := appaccess.NewEnrolPasskey(d).Handle(t.Context(), appaccess.EnrolPasskeyCommand{
				Pending: cookie.Reveal(), Cookie: begun.Cookie.Reveal(), ClientIP: anAddress(),
				Credential: testkit.NewSyncedAuthenticator(passkeyOrigin).Create(t, begun.Options),
			})
			if codeOf(err) != tt.want || (res.Caller.Session != nil) != (tt.want == "") {
				t.Errorf("the enrolment held meanwhile = %+v, %v; want %q", res.Caller, err, tt.want)
			}
			if held, err := store.Passkeys(t.Context(), h.member.ID); err != nil || len(held) != holds {
				t.Errorf("%d passkeys held, %v; want %d", len(held), err, holds)
			}
		})
	}
}
