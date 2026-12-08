package access_test

import (
	"context"
	"errors"
	"testing"
	"time"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/testkit"
)

var errStep = errors.New("the step failed")

// failingAt is the store, and the identities of another context, failing at
// the step it names.
type failingAt struct {
	*pgaccess.Store
	step string
}

func (f failingAt) fails(step string) error {
	if f.step == step {
		return errStep
	}
	return nil
}

func (f failingAt) RemoveCreatorPassword(ctx context.Context, m access.MemberID, at time.Time) error {
	return errors.Join(f.fails("password"), f.Store.RemoveCreatorPassword(ctx, m, at))
}

func (f failingAt) ConsumePasswordResets(ctx context.Context, m access.MemberID, at time.Time) (int, error) {
	n, err := f.Store.ConsumePasswordResets(ctx, m, at)
	return n, errors.Join(f.fails("password resets"), err)
}

func (f failingAt) RevokeMemberSessions(ctx context.Context, m access.MemberID, at time.Time) (int, error) {
	n, err := f.Store.RevokeMemberSessions(ctx, m, at)
	return n, errors.Join(f.fails("sessions"), err)
}

func (f failingAt) RevokePersonalTokens(ctx context.Context, m access.MemberID, at time.Time) (int, error) {
	n, err := f.Store.RevokePersonalTokens(ctx, m, at)
	return n, errors.Join(f.fails("tokens"), err)
}

func (f failingAt) DeletePasskey(ctx context.Context, p access.PasskeyID) error {
	return errors.Join(f.fails("passkeys"), f.Store.DeletePasskey(ctx, p))
}

func (f failingAt) HoldProviders(context.Context, access.MemberID) error { return nil }

func (f failingAt) UnlinkAll(context.Context, access.Member, string, governance.Request) (int, error) {
	return 0, f.fails("identities")
}

// Ending a creator's access is all or nothing: a sign-in that could not end
// one of their ways in fails, and gives the member nothing.
func TestACreatorsAccessEndsAltogetherOrNotAtAll(t *testing.T) {
	pool := testkit.Pool(t)
	store, tx, ids := pgaccess.NewStore(pool), postgres.NewTransactor(pool), id.NewSource(clock.System{})
	for _, step := range []string{"password", "password resets", "sessions", "tokens", "passkeys", "identities", ""} {
		t.Run("failing at "+step, func(t *testing.T) {
			m := testkit.NewMember(t, pool, func(m *access.Member) { m.CreatorSetPassword = true })
			passkey := id.New[access.Passkey](ids)
			if err := store.CreatePasskey(t.Context(), access.Passkey{
				ID: passkey, Member: m.ID, Name: "Laptop", CreatedAt: time.Now(),
				PasskeyCredential: access.PasskeyCredential{CredentialID: []byte(passkey.String()), PublicKey: []byte("key")},
			}); err != nil {
				t.Fatal(err)
			}
			f := failingAt{Store: store, step: step}
			creator := appaccess.NewCreatorAccess(f, f, testkit.Record(pool), clock.System{}, ids)

			err := tx.Within(t.Context(), func(ctx context.Context) error {
				return creator.EndForSSO(ctx, appaccess.SSOTakeover{Member: m.ID, Provider: "corp"})
			})

			var after access.Member
			var holdsPassword bool
			if readErr := tx.Within(t.Context(), func(ctx context.Context) (err error) {
				after, holdsPassword, err = store.LockMember(ctx, m.ID)
				return err
			}); readErr != nil {
				t.Fatal(readErr)
			}
			held, readErr := store.Passkeys(t.Context(), m.ID)
			if readErr != nil {
				t.Fatal(readErr)
			}
			if step == "" {
				if err != nil || after.CreatorSetPassword || holdsPassword || len(held) != 0 {
					t.Errorf("ended with %v: marked %t, password %t, %d passkeys; want all gone", err, after.CreatorSetPassword, holdsPassword, len(held))
				}
				return
			}
			if !errors.Is(err, errStep) || !after.CreatorSetPassword || !holdsPassword || len(held) != 1 {
				t.Errorf("failed with %v: marked %t, password %t, %d passkeys; want the failure and all kept", err, after.CreatorSetPassword, holdsPassword, len(held))
			}
		})
	}
}
