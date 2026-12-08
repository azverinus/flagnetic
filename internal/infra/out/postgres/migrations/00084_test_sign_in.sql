-- +goose Up

-- An instance admin tries an auth provider while signed in: like a link, the
-- attempt is bound to the member and the session that started it.
-- Replaced below by a wider check, which admits all the previous minor writes.
-- squawk-ignore ban-drop-constraint
ALTER TABLE sso_attempts DROP CONSTRAINT sso_attempts_intent_check;
-- An attempt lives ten minutes, so the table holds few rows to check.
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE sso_attempts ADD CONSTRAINT sso_attempts_intent_check CHECK (intent IN ('login', 'link', 'reauthenticate', 'test'));

-- What a test sign-in found, kept ten minutes for the member who started it.
CREATE TABLE sso_test_results (
    id          uuid        PRIMARY KEY,
    provider_id uuid        NOT NULL REFERENCES auth_providers (id) ON DELETE CASCADE,
    member_id   uuid        NOT NULL REFERENCES members (id),
    -- The claims received and what a sign-in would have done with them, read
    -- only as a whole.
    result      jsonb       NOT NULL,
    created_at  timestamptz NOT NULL,
    expires_at  timestamptz NOT NULL
);

CREATE INDEX sso_test_results_provider ON sso_test_results (provider_id);
CREATE INDEX sso_test_results_member ON sso_test_results (member_id);
CREATE INDEX sso_test_results_expiry ON sso_test_results (expires_at);
