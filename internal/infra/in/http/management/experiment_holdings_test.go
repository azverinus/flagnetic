package management_test

import (
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
)

// An experiment names the environments whose rules serve it, whether the
// flag is on or off there, by the environments' order, in every answer
// carrying it; one no rule serves names none, as an empty list.
func TestAnExperimentNamesTheEnvironmentsWhoseRulesServeIt(t *testing.T) {
	f := startExperiments(t)
	created := createExperiment(t, f.admin, f.project.Key, startableExperiment("held"))
	if created.Environments == nil || len(created.Environments) != 0 || created.ActiveAlerts != 0 {
		t.Errorf("created = environments %v, active_alerts %d, want none", created.Environments, created.ActiveAlerts)
	}
	createExperiment(t, f.admin, f.project.Key, validExperiment("unheld"))
	mustPut(t, f.admin, f.project.Key, "checkout_title", "production", 1, holding("held"))
	off := holding("held")
	off.On = false
	mustPut(t, f.admin, f.project.Key, "checkout_title", "staging", 1, off)
	var want []string
	for _, key := range environmentKeys(t, f.admin, f.project.Key) {
		if key == "production" || key == "staging" {
			want = append(want, key)
		}
	}

	got := do(f.admin.GetExperimentWithResponse(t.Context(), f.project.Key, "held"))
	if got.JSON200 == nil || !slices.Equal(got.JSON200.Environments, want) {
		t.Fatalf("GET held = %d %s, want environments %v", got.StatusCode(), got.Body, want)
	}
	if started := mustStart(t, f.admin, f.project.Key, "held", 1); !slices.Equal(started.Environments, want) {
		t.Errorf("started = environments %v, want %v", started.Environments, want)
	}
	unheld := do(f.admin.GetExperimentWithResponse(t.Context(), f.project.Key, "unheld"))
	if unheld.JSON200 == nil || !strings.Contains(string(unheld.Body), `"environments":[]`) {
		t.Errorf("GET unheld = %d %s, want an empty list of environments", unheld.StatusCode(), unheld.Body)
	}
	cloned := do(f.admin.CloneExperimentWithResponse(t.Context(), f.project.Key, "held", management.ExperimentClone{Key: "held_again"}))
	if cloned.JSON201 == nil || len(cloned.JSON201.Environments) != 0 {
		t.Errorf("clone = %d %s, want no environment: the rules serve the original", cloned.StatusCode(), cloned.Body)
	}

	page := do(f.admin.ListExperimentsWithResponse(t.Context(), f.project.Key, &management.ListExperimentsParams{Limit: ptr(1)}))
	if page.JSON200 == nil || len(page.JSON200.Items) != 1 || page.JSON200.Total != 3 || !slices.Equal(page.JSON200.Items[0].Environments, want) {
		t.Errorf("first page of 1 = %d %s, want held, holding %v, of 3", page.StatusCode(), page.Body, want)
	}
	held := do(f.admin.ListExperimentsWithResponse(t.Context(), f.project.Key, &management.ListExperimentsParams{Environment: &[]string{"staging"}}))
	if held.JSON200 == nil || len(held.JSON200.Items) != 1 || held.JSON200.Items[0].Key != "held" || held.JSON200.Total != 1 {
		t.Errorf("held by staging = %d %s, want held alone, off there", held.StatusCode(), held.Body)
	}

	res := do(f.admin.ListExperimentsWithResponse(t.Context(), f.project.Key,
		&management.ListExperimentsParams{Environment: ptr(slices.Repeat([]string{"staging"}, 51))}))
	if pr := assertProblem(t, "51 environments", res.StatusCode(), res.Body, http.StatusBadRequest, "invalid_request"); valueOr(pr.Detail) != "environment takes at most 50 values" {
		t.Errorf("51 environments: detail = %q", valueOr(pr.Detail))
	}
}
