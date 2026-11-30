package testkit

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
)

// migrateAttempts is how often migrate applies the migrations before it gives
// up on a lock.
const migrateAttempts = 10

// migrate applies the server's migrations to pool's schema, again when one
// gave up waiting for a lock. Test packages share one database, and an index
// built concurrently waits for every transaction open in it, whatever its
// schema: another package's test holding one open past the migrations' lock
// timeout fails a migration that nothing is wrong with.
func migrate(ctx context.Context, pool *pgxpool.Pool) error {
	for attempt := 1; ; attempt++ {
		_, err := postgres.Migrate(ctx, pool, postgres.Migrations())
		var pgErr *pgconn.PgError
		const lockNotAvailable = "55P03"
		if err == nil || attempt == migrateAttempts || !errors.As(err, &pgErr) || pgErr.Code != lockNotAvailable {
			return err
		}
	}
}
