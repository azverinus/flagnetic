package testkit_test

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// A transaction open anywhere in the database for longer than a migration
// waits for a lock holds a concurrent index build back until it gives up. The
// test holds one in a server of its own: held in the shared database, it would
// fail the migrations of every package tested at the same time.
func TestMigratingGoesOnPastATransactionHeldLongerThanTheLockTimeout(t *testing.T) {
	pool, err := pgxpool.New(t.Context(), testkit.OtherCluster(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	held, err := pool.BeginTx(t.Context(), pgx.TxOptions{IsoLevel: pgx.RepeatableRead})
	if err != nil {
		t.Fatal(err)
	}
	// The first statement takes the snapshot the index build waits for.
	if _, err := held.Exec(t.Context(), "SELECT pg_current_snapshot()"); err != nil {
		t.Fatal(err)
	}
	released := make(chan error, 1)
	go func() {
		time.Sleep(postgres.MigrationLockTimeout + 3*time.Second)
		released <- held.Rollback(t.Context())
	}()

	if err := testkit.Migrate(t.Context(), pool); err != nil {
		t.Errorf("migrate: %v", err)
	}
	if err := <-released; err != nil {
		t.Fatal(err)
	}
}
