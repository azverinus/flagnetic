-- +goose Up

-- Passkeys: the public keys of the credentials members hold on their devices
-- or in a password manager. The private key never reaches the instance.
CREATE TABLE passkeys (
    id              uuid        PRIMARY KEY,
    member_id       uuid        NOT NULL REFERENCES members (id),
    -- The identifier the authenticator gave the credential.
    credential_id   bytea       NOT NULL CONSTRAINT passkeys_credential_id_key UNIQUE
                                CHECK (length(credential_id) BETWEEN 1 AND 1023),
    -- A COSE key.
    public_key      bytea       NOT NULL CHECK (length(public_key) > 0),
    -- An unsigned 32-bit counter, hence wider than integer.
    sign_count      bigint      NOT NULL CHECK (sign_count >= 0),
    transports      text[]      NOT NULL,
    -- The authenticator's model, all zeros when it does not say.
    aaguid          uuid        NOT NULL,
    -- Whether the credential may be synced between devices, and whether it
    -- was when last used.
    backup_eligible boolean     NOT NULL,
    backed_up       boolean     NOT NULL,
    name            text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 64),
    created_at      timestamptz NOT NULL,
    last_used_at    timestamptz,
    CHECK (backup_eligible OR NOT backed_up)
);

CREATE INDEX passkeys_member ON passkeys (member_id);

-- Ceremonies: one exchange with an authenticator each, from the options a
-- browser is given to the answer it brings back. Finishing one deletes it, so
-- a challenge is answered once.
CREATE TABLE webauthn_ceremonies (
    id          uuid        PRIMARY KEY,
    challenge   bytea       NOT NULL CHECK (length(challenge) = 32),
    purpose     text        NOT NULL CONSTRAINT webauthn_ceremonies_purpose_check
                            CHECK (purpose IN ('register', 'sign_in', 'second_factor', 'enrol', 'reauthenticate', 'invitation')),
    -- Null while who answers is not known yet.
    member_id   uuid        REFERENCES members (id),
    -- Binds the ceremony to the browser that began it: the SHA-256 of its
    -- cookie.
    cookie_hash bytea       NOT NULL CONSTRAINT webauthn_ceremonies_cookie_hash_key UNIQUE CHECK (length(cookie_hash) = 32),
    created_at  timestamptz NOT NULL,
    expires_at  timestamptz NOT NULL
);

CREATE INDEX webauthn_ceremonies_expiry ON webauthn_ceremonies (expires_at);
