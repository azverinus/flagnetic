-- +goose Up

-- When the member last proved who they are in the session: when it opened, or
-- when they re-authenticated since. It may be null, read as the opening: a
-- replica of the previous minor opens sessions without writing it while this
-- one rolls out.
ALTER TABLE sessions ADD COLUMN authenticated_at timestamptz;
UPDATE sessions SET authenticated_at = created_at;

-- A member re-authenticates through an auth provider while signed in: like a
-- link, the attempt is bound to the member and the session that started it.
-- Replaced below by a wider check, which admits all the previous minor writes.
-- squawk-ignore ban-drop-constraint
ALTER TABLE sso_attempts DROP CONSTRAINT sso_attempts_intent_check;
-- Replaced below by a wider check, which admits all the previous minor writes.
-- squawk-ignore ban-drop-constraint
ALTER TABLE sso_attempts DROP CONSTRAINT sso_attempts_link_binding;
-- An attempt lives ten minutes, so the table holds few rows to check.
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE sso_attempts ADD CONSTRAINT sso_attempts_intent_check CHECK (intent IN ('login', 'link', 'reauthenticate'));
-- An attempt lives ten minutes, so the table holds few rows to check.
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE sso_attempts ADD CONSTRAINT sso_attempts_session_binding CHECK (
    (intent <> 'login') = (member_id IS NOT NULL) AND (intent <> 'login') = (session_id IS NOT NULL)
);
