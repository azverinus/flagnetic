package workspace_test

import (
	"reflect"
	"testing"

	"github.com/azverinus/flagnetic/internal/domain/workspace"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// environments returns environments of one project keyed keys, placed in
// that order with the sort orders given.
func environments(t *testing.T, keys []string, orders []int) []workspace.Environment {
	t.Helper()
	project := newProjectID()
	src := ids()
	out := make([]workspace.Environment, len(keys))
	for i, key := range keys {
		e, err := workspace.NewEnvironment(id.New[workspace.Environment](src), project, key, key, orders[i], now)
		if err != nil {
			t.Fatal(err)
		}
		out[i] = e
	}
	return out
}

func keysOf(envs []workspace.Environment) []string {
	out := make([]string, len(envs))
	for i, e := range envs {
		out[i] = e.Key
	}
	return out
}

func TestReorderingPlacesTheEnvironmentsInTheOrderOfTheKeys(t *testing.T) {
	envs := environments(t, []string{"development", "staging", "production"}, []int{1, 2, 3})
	out, changed, err := workspace.Reorder(envs, []string{"production", "development", "staging"})
	if err != nil || !changed {
		t.Fatalf("reorder = %v, %v", changed, err)
	}
	if got := keysOf(out); !reflect.DeepEqual(got, []string{"production", "development", "staging"}) {
		t.Errorf("order = %v", got)
	}
	for i, e := range out {
		if e.SortOrder != i+1 {
			t.Errorf("%s sort order = %d, want %d", e.Key, e.SortOrder, i+1)
		}
		// The order belongs to the project: an environment's own version,
		// which edits of it are judged against, does not move.
		if e.Version != 1 || !e.UpdatedAt.Equal(now) {
			t.Errorf("%s version %d updated %v moved", e.Key, e.Version, e.UpdatedAt)
		}
	}
}

func TestReorderingToTheOrderTheProjectHasChangesNothing(t *testing.T) {
	envs := environments(t, []string{"development", "production"}, []int{1, 2})
	out, changed, err := workspace.Reorder(envs, []string{"development", "production"})
	if err != nil || changed || !reflect.DeepEqual(out, envs) {
		t.Errorf("reorder = %v, %v, %v", keysOf(out), changed, err)
	}
}

func TestReorderingNumbersTheEnvironmentsFromOneAndLeavesAnUnchangedOrderAlone(t *testing.T) {
	// A deleted environment leaves a gap in the sort orders. The order the
	// project has is left as it is, gap and all; a new one is numbered
	// from 1.
	envs := environments(t, []string{"development", "production"}, []int{1, 3})
	same, changed, err := workspace.Reorder(envs, []string{"development", "production"})
	if err != nil || changed || same[1].SortOrder != 3 {
		t.Errorf("same order = %+v, %v, %v", same, changed, err)
	}
	moved, changed, err := workspace.Reorder(envs, []string{"production", "development"})
	if err != nil || !changed || moved[0].SortOrder != 1 || moved[1].SortOrder != 2 {
		t.Errorf("new order = %+v, %v, %v", moved, changed, err)
	}
}

func TestReorderingRefusesKeysThatAreNotEachEnvironmentOnce(t *testing.T) {
	envs := environments(t, []string{"development", "staging", "production"}, []int{1, 2, 3})
	_, _, err := workspace.Reorder(envs, []string{"production", "qa", "production"})
	e, ok := apperrors.From(err)
	if !ok || e.Kind != apperrors.KindInvalid || e.Code != "invalid_environment_order" {
		t.Fatalf("refusal = %v", err)
	}
	type found struct {
		pointer, code string
		params        map[string]any
	}
	var got []found
	for _, v := range e.Violations {
		got = append(got, found{v.Pointer, v.Code, v.Params})
	}
	want := []found{
		{"/keys/1", "unknown_environment", nil},
		{"/keys/2", "duplicate_environment", nil},
		{"/keys", "missing_environment", map[string]any{"key": "development"}},
		{"/keys", "missing_environment", map[string]any{"key": "staging"}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("violations = %+v, want %+v", got, want)
	}
}
