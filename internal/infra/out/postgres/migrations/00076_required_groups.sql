-- +goose Up

-- The groups of which a person must claim at least one to sign in through the
-- provider; empty requires none. A replica of the previous release leaves the
-- column as it is, and its default on the providers it adds.
ALTER TABLE auth_providers ADD COLUMN required_groups text[] NOT NULL DEFAULT '{}';
