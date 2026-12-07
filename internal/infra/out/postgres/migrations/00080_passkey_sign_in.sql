-- +goose Up

-- Whether a passkey alone signs a member in. A replica of the previous minor
-- leaves the column as it is.
ALTER TABLE auth_settings ADD COLUMN passkey_sign_in_enabled boolean NOT NULL DEFAULT true;

-- A session may be opened with a passkey, through no auth provider.
-- Replaced below by a wider check, which admits all the previous minor writes.
-- squawk-ignore ban-drop-constraint
ALTER TABLE sessions DROP CONSTRAINT sessions_method_check;
-- Not checked against the sessions there are, which passed the narrower check:
-- reading them all would hold the table against every request meanwhile.
ALTER TABLE sessions ADD CONSTRAINT sessions_method_check CHECK (
    (method IN ('local', 'passkey') AND provider IS NULL) OR (method IN ('oidc', 'saml', 'oauth2') AND provider IS NOT NULL)
) NOT VALID;
