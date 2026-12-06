-- +goose Up

-- An auth provider starts as a draft: created with its kind or preset, name
-- and slug, and given its connection and domains before it is enabled.
--
-- preset is the well-known identity provider it was created from, null for one
-- configured by hand. icon is the mark of its sign-in button, null only on a
-- row a replica of the previous release wrote, which reads as its kind's.
-- enabled_at is when it was last enabled, read only while it is.
ALTER TABLE auth_providers
    ADD COLUMN preset     text,
    ADD COLUMN icon       text,
    ADD COLUMN enabled_at timestamptz;

UPDATE auth_providers
SET icon       = CASE kind WHEN 'saml' THEN 'shield' ELSE 'key' END,
    enabled_at = CASE WHEN enabled THEN updated_at END;

-- What a draft lacks is empty, not null, since a replica of the previous
-- release reads a kind's columns as always set. So the check that an OIDC
-- provider's columns are set and every other's null stays as it is; the SAML
-- one, which also asked for a source and a certificate, is replaced by one of
-- the same shape, and what a sign-in needs is asked of an enabled provider
-- alone.
--
-- Both constraints are checked against the existing rows here: the table holds
-- the few identity providers of an instance, and every row passes the stricter
-- checks they replace.
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE auth_providers ADD CONSTRAINT auth_providers_saml_columns CHECK ((kind = 'saml') = (
    saml_idp_entity_id IS NOT NULL AND saml_idp_sso_url IS NOT NULL AND saml_idp_certificates IS NOT NULL
    AND saml_metadata_refreshed_at IS NOT NULL AND saml_sign_requests IS NOT NULL AND saml_name_id_format IS NOT NULL
    AND saml_email_attribute IS NOT NULL AND saml_name_attribute IS NOT NULL AND saml_groups_attribute IS NOT NULL
    AND saml_sp_certificate IS NOT NULL AND saml_sp_key_sealed IS NOT NULL
));

-- As above: a handful of rows, all of which pass.
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE auth_providers ADD CONSTRAINT auth_providers_complete_when_enabled CHECK (NOT enabled OR (
    cardinality(domains) > 0
    AND (kind <> 'oidc' OR (oidc_issuer <> '' AND oidc_client_id <> '' AND oidc_client_secret_sealed <> ''))
    AND (kind <> 'saml' OR (
        (saml_metadata_url IS NULL) <> (saml_metadata_xml IS NULL)
        AND saml_idp_entity_id <> '' AND saml_idp_sso_url <> '' AND cardinality(saml_idp_certificates) > 0
    ))
));

-- The previous release relies on neither check: it validates what it writes,
-- and it reads the empty values a draft holds.
-- squawk-ignore ban-drop-constraint
ALTER TABLE auth_providers DROP CONSTRAINT auth_providers_saml_fields;
-- As above: an empty list of domains reads as vouching for nobody.
-- squawk-ignore ban-drop-constraint
ALTER TABLE auth_providers DROP CONSTRAINT auth_providers_domains_check;
