package workspace

import (
	"fmt"

	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
)

// Reorder returns envs, all of one project's environments in their current
// order, in the order keys names them, each numbered from 1 in that order,
// and whether that order differs from the current one; when it does not,
// envs are returned as they are, a gap a deleted environment left
// included. keys must name every environment exactly once, so a reorder
// sent before an environment was created or deleted is refused rather than
// leaving one unplaced. The environments keep their versions: the order
// belongs to the project, and an edit of one environment is not refused
// because another member reordered them.
func Reorder(envs []Environment, keys []string) ([]Environment, bool, error) {
	byKey := make(map[string]Environment, len(envs))
	for _, e := range envs {
		byKey[e.Key] = e
	}
	var violations []apperrors.Violation
	seen := make(map[string]bool, len(keys))
	for i, key := range keys {
		pointer := fmt.Sprintf("/keys/%d", i)
		switch _, known := byKey[key]; {
		case !known:
			violations = append(violations, apperrors.Violation{
				Pointer: pointer, Code: "unknown_environment", Detail: "the project has no environment with this key",
			})
		case seen[key]:
			violations = append(violations, apperrors.Violation{
				Pointer: pointer, Code: "duplicate_environment", Detail: "an environment is listed once",
			})
		}
		seen[key] = true
	}
	for _, e := range envs {
		if !seen[e.Key] {
			violations = append(violations, apperrors.Violation{
				Pointer: "/keys", Code: "missing_environment", Detail: "the order leaves out the environment " + e.Key,
				Params: map[string]any{"key": e.Key},
			})
		}
	}
	if len(violations) > 0 {
		return nil, false, apperrors.Invalid("invalid_environment_order",
			"the order must list every environment of the project exactly once", violations...)
	}
	changed := false
	for i, e := range envs {
		changed = changed || keys[i] != e.Key
	}
	if !changed {
		return envs, false, nil
	}
	out := make([]Environment, len(keys))
	for i, key := range keys {
		e := byKey[key]
		e.SortOrder = i + 1
		out[i] = e
	}
	return out, true, nil
}
