-- +goose Up

-- Whether the member's password was chosen by whoever created them, who knows
-- it: until the member resets or changes it, an auth provider that takes the
-- member over ends it, with every way in opened while it worked. False for
-- every member the previous minor creates, which sets no password for others.
ALTER TABLE members ADD COLUMN password_set_by_creator boolean NOT NULL DEFAULT false;
