-- +goose Up

-- A group mapping may match every member its provider knows instead of one
-- group; it grants a role in a project, never instance admin. Such a mapping
-- has an empty group, not a null one, since a replica of the previous release
-- reads the column as always set: to it the mapping names a group nobody is
-- in, and grants nothing.
ALTER TABLE group_mappings ADD COLUMN all_members boolean NOT NULL DEFAULT false;

-- Replaced below by a wider check, which admits all the previous release
-- writes.
-- squawk-ignore ban-drop-constraint
ALTER TABLE group_mappings DROP CONSTRAINT group_mappings_group_check;
-- The table holds the few mappings of an instance's providers, all of which
-- name a group.
-- squawk-ignore constraint-missing-not-valid
ALTER TABLE group_mappings ADD CONSTRAINT group_mappings_group_check CHECK (
    CASE WHEN all_members THEN "group" = '' AND NOT instance_admin ELSE btrim("group") <> '' END
);
