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
		}, "invalid_credentials"},
		"local login is switched off": {func(t *testing.T, _ passkeyHolder, _ access.Passkey) {
			t.Helper()
			closeLocalLogin(t)
		}, "local_login_disabled"},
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
					Tx: postgres.NewTransactor(pool), Store: store(t), WebAuthn: protocolHeld(t, func() { tt.meanwhile(t, h, p) }),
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
