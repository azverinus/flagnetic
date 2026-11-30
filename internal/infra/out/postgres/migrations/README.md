# Migrations

The schema of the server, applied in order by `flagnetic migrate`.

- SQL files only, named `NNNNN_what_it_does.sql` with goose's `-- +goose Up`
  annotation. They are embedded in the binary.
- Use only what PostgreSQL 16 offers: it is the oldest supported version.
- Never read the database clock (`now()`, `current_timestamp` and their
  relatives), not even in a column default: every time is written by the
  application from its own clock, so that a test moving the clock moves all
  time at once.
- Migrations are append-only from v0.1.0 on: a released migration is never
  edited, renamed or removed, since databases in the field have already
  applied it and would never see the change. A change is a new migration.
  `released.sum` lists the SHA-256 of every released file, and a test fails
  when a listed file changes or disappears. CI fails when a file of the latest
  server tag is not listed, and on the server's release pull request when a
  migration it ships is not. A release that ships new
  migrations appends them: `sha256sum NNNNN_*.sql >> released.sum` for each
  new file, in order.
- An index on a table that already holds rows is built with `CREATE INDEX
  CONCURRENTLY`, in a `-- +goose NO TRANSACTION` file that holds that one
  statement and names the index. A build that fails (it waits for every
  transaction open in the database, for at most the lock timeout) leaves an
  invalid index, which the next run drops before it builds it again.
- A migration runs forward only and loses no data. A change that would break
  the running version (renaming or dropping a column or table, tightening a
  constraint on existing rows) goes expand/contract: one release adds the new
  shape and writes both, a later one removes the old shape once nothing reads
  it, one minor after the code stops using it. squawk lints each added file
  (`.squawk.toml`); an exception is a `-- squawk-ignore <rule>` line with its
  reason in a comment on the line before.
- Name an index `<table>_<what it serves>`, without an `_idx` suffix; the
  schema tests check it.
