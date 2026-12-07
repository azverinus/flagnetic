-- +goose Up

-- The experimental features the instance switched on, none until an instance
-- admin does. They are kept with the auth settings so that whoever reads or
-- locks the settings judges by both. A replica of the previous minor leaves
-- the column as it is.
ALTER TABLE auth_settings ADD COLUMN experimental_features text[] NOT NULL DEFAULT '{}'
    CONSTRAINT auth_settings_experimental_features_check
    CHECK (experimental_features <@ ARRAY['passkeys', 'github', 'google', 'yandex', 'oauth2']);
