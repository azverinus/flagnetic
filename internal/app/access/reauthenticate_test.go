package access_test

import (
	"crypto/rand"
	"testing"
	"time"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/infra/out/password"
	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// holdAReauthentication signs m in, starts a re-authentication with m's right
// password whose verification is held, runs interleave while it is held, and
// returns its outcome.
func holdAReauthentication(t *testing.T, m testkit.Member, interleave func(session access.Session)) error {
	t.Helper()
	pool := testkit.Pool(t)
	signedIn, err := newSignIn(t, password.NewHasher(password.DefaultParams)).Handle(t.Context(),
		appaccess.SignInCommand{Email: m.Email, Password: secret.New(m.Password), ClientIP: anAddress()})
	if err != nil {
		t.Fatal(err)
	}
	v := &heldVerify{Hasher: password.NewHasher(password.DefaultParams), verified: make(chan struct{}), release: make(chan struct{})}
	c := clock.System{}
	store := pgaccess.NewStore(pool)
	h := appaccess.NewReauthenticate(appaccess.ReauthenticateDeps{
		Tx: postgres.NewTransactor(pool), Store: store, Settings: store, Hasher: v, Audit: testkit.Record(pool), Clock: c, IDs: id.NewSource(c),
	})
	result := make(chan error, 1)
	go func() {
		result <- h.Handle(t.Context(), appaccess.ReauthenticateCommand{
			Caller: signedIn.Caller, Password: secret.New(m.Password), ClientIP: anAddress(),
			Request: governance.Request{Actor: appaccess.ActorOf(signedIn.Caller)},
		})
	}()
	<-v.verified
	interleave(*signedIn.Caller.Session)
	close(v.release)
	return <-result
}

// deactivate deactivates m from the command line.
func deactivate(t *testing.T, m testkit.Member) {
	t.Helper()
	c := clock.System{}
	pool := testkit.Pool(t)
	if _, err := appaccess.NewDeactivateMember(postgres.NewTransactor(pool), pgaccess.NewStore(pool), testkit.Record(pool), c, id.NewSource(c)).
		Handle(t.Context(), m.ID, governance.Request{Actor: cli}); err != nil {
		t.Fatal(err)
	}
}

func TestAReauthenticationHeldWhileWhatItProvesChangesIsRefused(t *testing.T) {
	const reset = "harbor-maple-signal-4411"
	testkit.RecordSecret(reset)
	tests := map[string]struct {
		interleave func(t *testing.T, m testkit.Member, s access.Session)
		want       string
	}{
		"a password reset completes": {
			func(t *testing.T, m testkit.Member, _ access.Session) {
				t.Helper()
				completeAPasswordReset(t, m, reset)
			}, "invalid_credentials",
		},
		"the member is deactivated": {func(t *testing.T, m testkit.Member, _ access.Session) {
			t.Helper()
			deactivate(t, m)
		}, "invalid_credentials"},
		"a passkey is registered": {func(t *testing.T, m testkit.Member, _ access.Session) {
			t.Helper()
			c := clock.System{}
			if err := pgaccess.NewStore(testkit.Pool(t)).CreatePasskey(t.Context(), access.Passkey{
				PasskeyCredential: access.PasskeyCredential{CredentialID: []byte(rand.Text()), PublicKey: []byte{1}},
				ID:                id.New[access.Passkey](id.NewSource(c)), Member: m.ID, Name: "Laptop", CreatedAt: c.Now(),
			}); err != nil {
				t.Fatal(err)
			}
		}, "second_factor_required"},
		"the session is revoked": {func(t *testing.T, _ testkit.Member, s access.Session) {
			t.Helper()
			if _, err := pgaccess.NewStore(testkit.Pool(t)).RevokeSessions(t.Context(), []access.SessionID{s.ID}, time.Now()); err != nil {
				t.Fatal(err)
			}
		}, "session_expired"},
		"local login is switched off": {func(t *testing.T, _ testkit.Member, _ access.Session) {
			t.Helper()
			if err := updateAuthSettings(t, func(s *access.AuthSettings) { s.LocalLoginEnabled = false }); err != nil {
				t.Fatal(err)
			}
		}, "local_login_disabled"},
	}
	for name, tt := range tests {
		t.Run(name, func(t *testing.T) {
			m := testkit.NewMember(t, testkit.Pool(t))
			if err := holdAReauthentication(t, m, func(s access.Session) { tt.interleave(t, m, s) }); codeOf(err) != tt.want {
				t.Errorf("the re-authentication held meanwhile: %v, want %s", err, tt.want)
			}
		})
	}
}
