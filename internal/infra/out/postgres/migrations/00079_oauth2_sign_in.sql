-- +goose Up

-- Auth providers that speak plain OAuth2: no discovery document and no ID
-- token, so the provider names its addresses and the user-info fields that say
-- who signed in. As for the other kinds, the columns are null for a provider of
-- another kind and all set for one of this kind, empty where a draft has
-- nothing yet. The client secret is sealed under the instance's secret key.
ALTER TABLE auth_providers
    ADD COLUMN oauth2_authorization_url      text,
    ADD COLUMN oauth2_token_url              text,
    ADD COLUMN oauth2_userinfo_url           text,
    ADD COLUMN oauth2_client_id              text,
    ADD COLUMN oauth2_client_secret_sealed   text,
    ADD COLUMN oauth2_scopes                 text[],
    ADD COLUMN oauth2_subject_claim          text,
    ADD COLUMN oauth2_email_claim            text,
    ADD COLUMN oauth2_email_verified_claim   text,
    ADD COLUMN oauth2_name_claim             text,
    ADD COLUMN oauth2_groups_claim           text,
    ADD COLUMN oauth2_require_verified_email boolean;

-- Replaced below by a wider check, which admits all the previous release
-- writes.
-- squawk-ignore ban-drop-constraint
ALTER TABLE auth_providers DROP CONSTRAINT auth_providers_kind_check;
-- The table holds the few identity providers of an instance.
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE auth_providers ADD CONSTRAINT auth_providers_kind_check CHECK (kind IN ('oidc', 'saml', 'oauth2'));
-- As above: a handful of rows, none of this kind.
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE auth_providers ADD CONSTRAINT auth_providers_oauth2_columns CHECK ((kind = 'oauth2') = (
    oauth2_authorization_url IS NOT NULL AND oauth2_token_url IS NOT NULL AND oauth2_userinfo_url IS NOT NULL
    AND oauth2_client_id IS NOT NULL AND oauth2_client_secret_sealed IS NOT NULL AND oauth2_scopes IS NOT NULL
    AND oauth2_subject_claim IS NOT NULL AND oauth2_email_claim IS NOT NULL AND oauth2_email_verified_claim IS NOT NULL
    AND oauth2_name_claim IS NOT NULL AND oauth2_groups_claim IS NOT NULL AND oauth2_require_verified_email IS NOT NULL
));
-- As above.
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE auth_providers ADD CONSTRAINT auth_providers_oauth2_complete_when_enabled CHECK (NOT enabled OR kind <> 'oauth2' OR (
    oauth2_authorization_url <> '' AND oauth2_token_url <> '' AND oauth2_userinfo_url <> ''
    AND oauth2_client_id <> '' AND oauth2_client_secret_sealed <> ''
));

-- Replaced below by a wider check, which admits all the previous release
-- writes.
-- squawk-ignore ban-drop-constraint
ALTER TABLE sessions DROP CONSTRAINT sessions_method_check;
-- Not checked against the sessions there are, which passed the narrower check:
-- reading them all would hold the table against every request meanwhile.
ALTER TABLE sessions ADD CONSTRAINT sessions_method_check CHECK (
    (method = 'local' AND provider IS NULL) OR (method IN ('oidc', 'saml', 'oauth2') AND provider IS NOT NULL)
) NOT VALID;
