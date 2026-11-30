package postgres

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"regexp"

	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/lock"
)

// A concurrent index build that fails, on a lock timeout for one, leaves its
// index behind, invalid: it serves no query, and its migration, not recorded as
// applied, would fail on every later run because the name is taken (or, with IF
// NOT EXISTS, be recorded with the index still invalid). So the runner drops
// such an index before it applies the migrations. It does so in Migrate, not in
// the files, because a released migration is never edited and a new one then
// needs no statement of its own for this.

var (
	sqlComment = regexp.MustCompile(`--[^\n]*`)
	// concurrentIndex captures the name, as written, of an index a migration
	// builds concurrently. Such an index has to be named, or a failed build of
	// it cannot be found again.
	concurrentIndex = regexp.MustCompile(`(?i)\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\s+(?:IF\s+NOT\s+EXISTS\s+)?("[^"]+"|\w+)\s+ON\b`)
)

// repairingLocker is the migrations' session lock that, once held, drops what a
// failed run left behind. Under the lock no other replica is building any of
// these indexes, so an invalid one is never one still being built.
type repairingLocker struct {
	lock.SessionLocker

	migrations fs.FS
}

func (l repairingLocker) SessionLock(ctx context.Context, conn *sql.Conn) error {
	if err := l.SessionLocker.SessionLock(ctx, conn); err != nil {
		return err
	}
	if err := dropFailedIndexes(ctx, conn, l.migrations); err != nil {
		return errors.Join(err, l.SessionUnlock(context.WithoutCancel(ctx), conn))
	}
	return nil
}

// dropFailedIndexes drops each invalid index that a migration not yet applied
// builds concurrently. Other invalid indexes stay: nothing here would build
// them again.
func dropFailedIndexes(ctx context.Context, conn *sql.Conn, migrations fs.FS) error {
	files, err := fs.Glob(migrations, "*.sql")
	if err != nil {
		return fmt.Errorf("list the migrations: %w", err)
	}
	for _, file := range files {
		content, err := fs.ReadFile(migrations, file)
		if err != nil {
			return fmt.Errorf("read the migration %s: %w", file, err)
		}
		created := concurrentIndex.FindAllStringSubmatch(sqlComment.ReplaceAllString(string(content), ""), -1)
		if len(created) == 0 {
			continue
		}
		version, err := goose.NumericComponent(file)
		if err != nil {
			return fmt.Errorf("read the version of the migration %s: %w", file, err)
		}
		applied, err := isApplied(ctx, conn, version)
		if err != nil {
			return err
		}
		if applied {
			continue
		}
		for _, match := range created {
			if err := dropIfInvalid(ctx, conn, match[1]); err != nil {
				return err
			}
		}
	}
	return nil
}

func isApplied(ctx context.Context, conn *sql.Conn, version int64) (bool, error) {
	var applied bool
	err := conn.QueryRowContext(ctx,
		`SELECT EXISTS (SELECT FROM goose_db_version WHERE version_id = $1 AND is_applied)`, version).Scan(&applied)
	if err != nil {
		return false, fmt.Errorf("read whether migration %d is applied: %w", version, err)
	}
	return applied, nil
}

// dropIfInvalid drops the index name, as written in the migration, from the
// schema being migrated, where the migration builds it, if it exists there and
// is invalid. It looks in that schema only: a search_path that also lists
// another instance's schema (public, say) would otherwise find that instance's
// index of the same name, which its own lock, not this one, guards and which it
// may be building right now. The drop is concurrent too, so it never queues the
// table's writes behind it; if it times out, the index stays invalid for the
// next run.
func dropIfInvalid(ctx context.Context, conn *sql.Conn, name string) error {
	var index string
	err := conn.QueryRowContext(ctx,
		`SELECT indexrelid::regclass::text FROM pg_index
		WHERE indexrelid = to_regclass(quote_ident(current_schema()) || '.' || $1) AND NOT indisvalid`, name).Scan(&index)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("look up the index %s: %w", name, err)
	}
	// index is PostgreSQL's own quoting of an existing relation's name.
	if _, err := conn.ExecContext(ctx, "DROP INDEX CONCURRENTLY IF EXISTS "+index); err != nil {
		return fmt.Errorf("drop the invalid index %s: %w", index, err)
	}
	return nil
}
