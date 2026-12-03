-- +goose Up

-- When the environment's ruleset last changed: written by the statement that
-- moves its ruleset version on, null while it has not changed since the
-- environment was created, which is then when it last changed.
ALTER TABLE environments ADD COLUMN ruleset_changed_at timestamptz;

-- A ruleset version is at least the clock in milliseconds when it was handed
-- out, and in practice that clock reading, so a version that is one (from 10^12,
-- September 2001, on) tells when the ruleset last changed. A smaller version was
-- never moved on by the clock: its ruleset has not changed since creation.
UPDATE environments
SET ruleset_changed_at = to_timestamp(ruleset_version / 1000.0)
WHERE ruleset_version >= 1000000000000;

-- A replica of the previous minor moves versions on without writing the
-- column while this one rolls out; the time it leaves behind is older than the
-- change, never later.
