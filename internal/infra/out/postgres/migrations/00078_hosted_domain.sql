-- +goose Up

-- The domain of the Google Workspace organization the person's account belongs
-- to, as the verified ID token says. NULL when it names none, and for an
-- attempt whose callback a replica of the previous release answered.
ALTER TABLE sso_attempts ADD COLUMN hosted_domain text;
