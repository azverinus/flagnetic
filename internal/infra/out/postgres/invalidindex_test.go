package postgres_test

import (
	"context"
	"crypto/rand"
	"errors"
	"io/fs"
	"net/url"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// ownDatabase creates a database for one test and returns its connection string.
// A schema is not enough here: a concurrent index build waits for every
// transaction open in its database, so a test that holds one in the database
// other packages test against would time out their migrations, and theirs this
// test's builds.
func ownDatabase(t *testing.T) string {
	t.Helper()
	shared := testkit.EmptyDatabase(t)
	admin, err := pgxpool.New(t.Context(), shared)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(admin.Close)
	name := "test_" + strings.ToLower(rand.Text())
	if _, err = admin.Exec(t.Context(), "CREATE DATABASE "+name); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = admin.Exec(context.WithoutCancel(t.Context()), "DROP DATABASE "+name+" WITH (FORCE)")
	})
	u, err := url.Parse(shared)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + name
	q := u.Query()
	q.Del("search_path")
	u.RawQuery = q.Encode()
	return u.String()
}

func ownPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	pool, err := pgxpool.New(t.Context(), ownDatabase(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool
}

// holdSnapshot opens a transaction that a concurrent index build in pool's
// database waits for, and returns what ends it.
func holdSnapshot(t *testing.T, pool *pgxpool.Pool) (release func()) {
	t.Helper()
	held, err := pool.BeginTx(t.Context(), pgx.TxOptions{IsoLevel: pgx.RepeatableRead})
	if err != nil {
		t.Fatal(err)
	}
	release = func() { _ = held.Rollback(context.WithoutCancel(t.Context())) }
	t.Cleanup(release)
	// The first read takes the snapshot.
	if _, err := held.Exec(t.Context(), "SELECT count(*) FROM pg_class"); err != nil {
		t.Fatal(err)
	}
	return release
}

func validIndex(t *testing.T, pool *pgxpool.Pool, name string) bool {
	t.Helper()
	var valid bool
	err := pool.QueryRow(t.Context(), "SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass($1)", name).Scan(&valid)
	if err != nil {
		t.Fatalf("look up the index %s: %v", name, err)
	}
	return valid
}

func wantLockTimeout(t *testing.T, err error) {
	t.Helper()
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "55P03" {
		t.Fatalf("Migrate beside an open transaction: error = %v, want a lock timeout (55P03)", err)
	}
}

func TestAConcurrentIndexThatGaveUpIsBuiltByTheNextRun(t *testing.T) {
	pool := ownPool(t)
	embedded := postgres.Migrations()
	names, err := fs.Glob(embedded, "*.sql")
	if err != nil {
		t.Fatal(err)
	}
	before := fstest.MapFS{}
	for _, name := range names {
		if name >= "00072" {
			continue
		}
		data, readErr := fs.ReadFile(embedded, name)
		if readErr != nil {
			t.Fatal(readErr)
		}
		before[name] = &fstest.MapFile{Data: data}
	}
	if _, err = postgres.Migrate(t.Context(), pool, before); err != nil {
		t.Fatal(err)
	}

	release := holdSnapshot(t, pool)
	_, err = postgres.Migrate(t.Context(), pool, embedded)
	wantLockTimeout(t, err)
	release()

	if _, err := postgres.Migrate(t.Context(), pool, embedded); err != nil {
		t.Fatalf("Migrate after the transaction ended: %v", err)
	}
	if !validIndex(t, pool, "audit_entries_project_seq") {
		t.Error("audit_entries_project_seq is invalid after the migrations were applied")
	}
}

// The forms a later migration may take: a quoted or unique index, and IF NOT
// EXISTS, which would otherwise record the migration and keep the invalid index.
func TestEveryFormOfAConcurrentIndexIsBuiltByTheNextRun(t *testing.T) {
	for name, create := range map[string]string{
		"x_id":     "CREATE INDEX CONCURRENTLY x_id ON x (id);",
		`"X_Uniq"`: `create unique index concurrently "X_Uniq" on x (id);`,
		"x_again":  "CREATE INDEX CONCURRENTLY IF NOT EXISTS\n    x_again ON x (id);",
	} {
		t.Run(name, func(t *testing.T) {
			pool := ownPool(t)
			first := fstest.MapFS{"00001_x.sql": migration("CREATE TABLE x (id int);")}
			both := fstest.MapFS{
				"00001_x.sql": first["00001_x.sql"],
				"00002_i.sql": {Data: []byte("-- +goose NO TRANSACTION\n-- +goose Up\n" + create + "\n")},
			}
			if _, err := postgres.Migrate(t.Context(), pool, first); err != nil {
				t.Fatal(err)
			}

			release := holdSnapshot(t, pool)
			_, err := postgres.Migrate(t.Context(), pool, both)
			wantLockTimeout(t, err)
			release()

			report, err := postgres.Migrate(t.Context(), pool, both)
			if err != nil || report.Applied != 1 {
				t.Fatalf("Migrate after the transaction ended = %+v, %v; want 1 applied", report, err)
			}
			if !validIndex(t, pool, name) {
				t.Errorf("%s is invalid after its migration was applied", name)
			}
		})
	}
}

// A database never migrated, with no record of applied migrations to look up
// before the first run, is migrated through a concurrent index build too.
func TestAFreshDatabaseIsMigratedThroughAConcurrentIndex(t *testing.T) {
	pool := ownPool(t)
	migrations := fstest.MapFS{
		"00001_x.sql": migration("CREATE TABLE x (id int);"),
		"00002_i.sql": {Data: []byte("-- +goose NO TRANSACTION\n-- +goose Up\nCREATE INDEX CONCURRENTLY x_id ON x (id);\n")},
	}
	report, err := postgres.Migrate(t.Context(), pool, migrations)
	if err != nil || report.Applied != 2 {
		t.Fatalf("Migrate on a fresh database = %+v, %v; want 2 applied", report, err)
	}
	if !validIndex(t, pool, "x_id") {
		t.Error("x_id is invalid after its migration was applied")
	}
}

// An instance whose search_path also lists another instance's schema, as
// "$user", public does, migrates its own schema only: an invalid index of the
// same name in the other schema is that instance's, under that instance's lock,
// and may be one it is building right now.
func TestMigratingLeavesAnInvalidIndexOfTheSameNameInAnotherSchema(t *testing.T) {
	dbURL := ownDatabase(t)
	own, err := pgxpool.New(t.Context(), dbURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(own.Close)
	var schema string
	if err = own.QueryRow(t.Context(), "SELECT current_schema()").Scan(&schema); err != nil {
		t.Fatal(err)
	}
	other := schema + "_other"
	t.Cleanup(func() { _, _ = own.Exec(context.WithoutCancel(t.Context()), "DROP SCHEMA "+other+" CASCADE") })
	for _, statement := range []string{
		"CREATE SCHEMA " + other,
		"CREATE TABLE " + other + ".x (id int)",
		"INSERT INTO " + other + ".x VALUES (1), (1)",
	} {
		if _, err = own.Exec(t.Context(), statement); err != nil {
			t.Fatal(err)
		}
	}
	// A unique index built concurrently over duplicates fails and stays.
	if _, err = own.Exec(t.Context(), "CREATE UNIQUE INDEX CONCURRENTLY x_id ON "+other+".x (id)"); err == nil {
		t.Fatal("built a unique index over duplicates")
	}

	u, err := url.Parse(dbURL)
	if err != nil {
		t.Fatal(err)
	}
	q := u.Query()
	q.Set("search_path", schema+","+other)
	u.RawQuery = q.Encode()
	pool, err := pgxpool.New(t.Context(), u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	migrations := fstest.MapFS{
		"00001_x.sql": migration("CREATE TABLE x (id int);"),
		"00002_i.sql": {Data: []byte("-- +goose NO TRANSACTION\n-- +goose Up\nCREATE INDEX CONCURRENTLY x_id ON x (id);\n")},
	}
	if _, err := postgres.Migrate(t.Context(), pool, migrations); err != nil {
		t.Fatal(err)
	}
	if !validIndex(t, pool, schema+".x_id") {
		t.Error("x_id in the migrated schema is invalid")
	}
	if validIndex(t, pool, other+".x_id") {
		t.Error("x_id in the other schema is valid, want it left invalid")
	}
}

// An invalid index no pending migration creates is not the runner's: nothing
// would build it again.
func TestMigratingLeavesAnInvalidIndexNoPendingMigrationCreates(t *testing.T) {
	pool := ownPool(t)
	first := fstest.MapFS{"00001_x.sql": migration("CREATE TABLE x (id int);")}
	if _, err := postgres.Migrate(t.Context(), pool, first); err != nil {
		t.Fatal(err)
	}
	// A unique index built concurrently over duplicates fails and stays.
	if _, err := pool.Exec(t.Context(), "INSERT INTO x VALUES (1), (1)"); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(t.Context(), "CREATE UNIQUE INDEX CONCURRENTLY x_other ON x (id)"); err == nil {
		t.Fatal("built a unique index over duplicates")
	}

	both := fstest.MapFS{
		"00001_x.sql": first["00001_x.sql"],
		"00002_y.sql": migration("ALTER TABLE x ADD COLUMN y int;"),
	}
	if _, err := postgres.Migrate(t.Context(), pool, both); err != nil {
		t.Fatal(err)
	}
	if validIndex(t, pool, "x_other") {
		t.Error("x_other is valid, want it left invalid")
	}
}

// Migrate repairs a failed concurrent build only when the migration is that one
// statement, naming its index: anything before it would stay applied, and a
// later run would apply it again.
func TestEveryMigrationBuildingAnIndexConcurrentlyCanRunAgain(t *testing.T) {
	migrations := postgres.Migrations()
	names, err := fs.Glob(migrations, "*.sql")
	if err != nil {
		t.Fatal(err)
	}
	create := regexp.MustCompile(`(?i)\bCREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY\b`)
	named := regexp.MustCompile(`(?i)^CREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY\s+(IF\s+NOT\s+EXISTS\s+)?("[^"]+"|\w+)\s+ON\s[^;]*;$`)
	comment := regexp.MustCompile(`--[^\n]*`)
	for _, name := range names {
		data, err := fs.ReadFile(migrations, name)
		if err != nil {
			t.Fatal(err)
		}
		statements := strings.TrimSpace(comment.ReplaceAllString(string(data), ""))
		if !create.MatchString(statements) {
			continue
		}
		if !strings.Contains(string(data), "-- +goose NO TRANSACTION") || !named.MatchString(statements) {
			t.Errorf("%s: a migration building an index concurrently is NO TRANSACTION and holds only that statement, naming the index", name)
		}
	}
}

// The drop of what a failed build left waits for the table's users too. One
// that times out fails the run, releases the migration lock and leaves the
// index for the next run.
func TestADropOfAnInvalidIndexThatGaveUpIsRepeatedByTheNextRun(t *testing.T) {
	pool := ownPool(t)
	first := fstest.MapFS{"00001_x.sql": migration("CREATE TABLE x (id int);")}
	both := fstest.MapFS{
		"00001_x.sql": first["00001_x.sql"],
		"00002_i.sql": {Data: []byte("-- +goose NO TRANSACTION\n-- +goose Up\nCREATE INDEX CONCURRENTLY x_id ON x (id);\n")},
	}
	if _, err := postgres.Migrate(t.Context(), pool, first); err != nil {
		t.Fatal(err)
	}

	// A transaction that has read the table: both the build and the drop wait
	// for it.
	reader, err := pool.BeginTx(t.Context(), pgx.TxOptions{IsoLevel: pgx.RepeatableRead})
	if err != nil {
		t.Fatal(err)
	}
	release := func() { _ = reader.Rollback(context.WithoutCancel(t.Context())) }
	t.Cleanup(release)
	if _, err = reader.Exec(t.Context(), "SELECT count(*) FROM x"); err != nil {
		t.Fatal(err)
	}
	_, err = postgres.Migrate(t.Context(), pool, both)
	wantLockTimeout(t, err)
	_, err = postgres.Migrate(t.Context(), pool, both)
	wantLockTimeout(t, err)
	release()

	report, err := postgres.Migrate(t.Context(), pool, both)
	if err != nil || report.Applied != 1 {
		t.Fatalf("Migrate after the transaction ended = %+v, %v; want 1 applied", report, err)
	}
	if !validIndex(t, pool, "x_id") {
		t.Error("x_id is invalid after its migration was applied")
	}
}
