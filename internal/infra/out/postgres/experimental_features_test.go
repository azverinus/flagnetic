package postgres_test

import (
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// beforeExperimentalFeatures is the last migration before passkeys had to be
// switched on.
const beforeExperimentalFeatures = 81

// An instance that had passkeys before the upgrade has them switched off
// after it, and keeps those its members registered.
func TestPasskeysFromBeforeExperimentalFeaturesAreKeptSwitchedOff(t *testing.T) {
	pool, err := pgxpool.New(t.Context(), testkit.EmptyDatabase(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err = postgres.Migrate(t.Context(), pool, upTo(t, beforeExperimentalFeatures)); err != nil {
		t.Fatal(err)
	}
	store, m := pgaccess.NewStore(pool), testkit.NewMember(t, pool)
	if err = store.CreatePasskey(t.Context(), access.Passkey{
		ID: id.New[access.Passkey](id.NewSource(clock.System{})), Member: m.ID, Name: "Laptop", CreatedAt: testkit.Start,
		PasskeyCredential: access.PasskeyCredential{CredentialID: []byte("credential"), PublicKey: []byte("key")},
	}); err != nil {
		t.Fatal(err)
	}

	if _, err = postgres.Migrate(t.Context(), pool, postgres.Migrations()); err != nil {
		t.Fatal(err)
	}
	settings, err := store.AuthSettings(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range access.ExperimentalFeatures() {
		if settings.Features.Has(f) {
			t.Errorf("%s is on after the upgrade, want it off", f)
		}
	}
	if held, err := store.Passkeys(t.Context(), m.ID); err != nil || len(held) != 1 {
		t.Errorf("the passkeys after the upgrade = %+v, %v; want the one registered before", held, err)
	}
}
