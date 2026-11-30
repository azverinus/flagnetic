package testkit_test

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// A transaction open anywhere in the database for longer than a migration
// waits for a lock holds a concurrent index build back until it gives up.
func TestMigratingGoesOnPastATransactionHeldLongerThanTheLockTimeout(t *testing.T) {
	held, err := testkit.Pool(t).BeginTx(t.Context(), pgx.TxOptions{IsoLevel: pgx.RepeatableRead})
	if err != nil {
		t.Fatal(err)
	}
	// The first read takes the snapshot the index build waits for.
	if _, err := held.Exec(t.Context(), "SELECT count(*) FROM members"); err != nil {
		t.Fatal(err)
	}
	released := make(chan error, 1)
	go func() {
		time.Sleep(postgres.MigrationLockTimeout + 3*time.Second)
		released <- held.Rollback(t.Context())
	}()

	testkit.FreshPool(t)
	if err := <-released; err != nil {
		t.Fatal(err)
	}
}
