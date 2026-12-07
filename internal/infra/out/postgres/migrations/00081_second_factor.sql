-- +goose Up

-- Of whom a passkey is required with their password. A replica of the previous
-- minor leaves the column as it is.
ALTER TABLE auth_settings ADD COLUMN passkey_required text NOT NULL DEFAULT 'off'
    CONSTRAINT auth_settings_passkey_required_check CHECK (passkey_required IN ('off', 'instance_admins', 'everyone'));

-- What confirmed the password a session opened with, null when nothing did.
ALTER TABLE sessions ADD COLUMN second_factor text;
-- Not checked against the sessions there are, which have none: reading them
-- all would hold the table against every request meanwhile.
ALTER TABLE sessions ADD CONSTRAINT sessions_second_factor_check CHECK (
    second_factor IS NULL OR (second_factor = 'passkey' AND method = 'local')
) NOT VALID;

-- Pending sign-ins: the password was right and the passkey is still owed.
-- Finishing one deletes it, so it is used once.
CREATE TABLE pending_sign_ins (
    id              uuid        PRIMARY KEY,
    member_id       uuid        NOT NULL REFERENCES members (id),
    -- What it waits for: a passkey the member holds, or their first.
    purpose         text        NOT NULL CONSTRAINT pending_sign_ins_purpose_check CHECK (purpose IN ('second_factor', 'enrol')),
    -- How the password was given.
    source          text        NOT NULL CONSTRAINT pending_sign_ins_source_check CHECK (source IN ('sign_in', 'reset', 'invitation')),
    -- Binds it to the browser the password was given in: the SHA-256 of its
    -- cookie.
    cookie_hash     bytea       NOT NULL CONSTRAINT pending_sign_ins_cookie_hash_key UNIQUE CHECK (length(cookie_hash) = 32),
    -- The SHA-256 of the member's stored password hash, so that a sign-in begun
    -- with a password changed since is not finished.
    password_digest bytea       NOT NULL CHECK (length(password_digest) = 32),
    -- The wrong answers given.
    failures        integer     NOT NULL DEFAULT 0 CHECK (failures >= 0),
    created_at      timestamptz NOT NULL,
    expires_at      timestamptz NOT NULL
);

CREATE INDEX pending_sign_ins_expiry ON pending_sign_ins (expires_at);
