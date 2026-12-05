package management_test

import (
	"net/http"
	"slices"
	"testing"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/testkit"
)

func reorder(t *testing.T, c *management.ClientWithResponses, project string, keys ...string) *management.ReorderEnvironmentsResponse {
	t.Helper()
	return do(c.ReorderEnvironmentsWithResponse(t.Context(), project, management.EnvironmentOrder{Keys: keys}))
}

func TestEveryListOfEnvironmentsFollowsTheOrderGiven(t *testing.T) {
	srv := testkit.StartServer(t)
	admin := testkit.Client(t, srv, testkit.InstanceAdminToken(t))
	p := createProject(t, admin, projectKey()).Key
	createFlag(t, admin, p, management.FlagCreate{Key: "checkout", Type: management.FlagTypeBoolean, Name: "Checkout"})
	want := []string{"production", "development", "staging"}

	res := reorder(t, admin, p, want...)
	if !status(t, "reorder", res.StatusCode(), res.Body, http.StatusOK) {
		return
	}
	for i, e := range res.JSON200.Items {
		if e.Key != want[i] || e.SortOrder != i+1 {
			t.Errorf("answered %d = %s at %d, want %s at %d", i, e.Key, e.SortOrder, want[i], i+1)
		}
	}
	if keys := environmentKeys(t, admin, p); !slices.Equal(keys, want) {
		t.Errorf("environments = %v, want %v", keys, want)
	}
	flag := do(admin.GetFlagWithResponse(t.Context(), p, "checkout"))
	if flag.JSON200 == nil {
		t.Fatalf("GET flag = %d %s", flag.StatusCode(), flag.Body)
	}
	var flagEnvs []string
	for _, c := range flag.JSON200.Environments {
		flagEnvs = append(flagEnvs, c.Environment)
	}
	if !slices.Equal(flagEnvs, want) {
		t.Errorf("flag's environments = %v, want %v", flagEnvs, want)
	}
	summary := do(admin.GetProjectSummaryWithResponse(t.Context(), p))
	if summary.JSON200 == nil {
		t.Fatalf("GET summary = %d %s", summary.StatusCode(), summary.Body)
	}
	var summaryEnvs []string
	for _, e := range summary.JSON200.Environments {
		summaryEnvs = append(summaryEnvs, e.Key)
	}
	if !slices.Equal(summaryEnvs, want) {
		t.Errorf("summary's environments = %v, want %v", summaryEnvs, want)
	}
	// A new environment comes after the reordered ones.
	created := do(admin.CreateEnvironmentWithResponse(t.Context(), p, management.EnvironmentCreate{Key: "qa", Name: "QA"}))
	if created.JSON201 == nil || created.JSON201.SortOrder != 4 {
		t.Errorf("created = %d %s, want qa fourth", created.StatusCode(), created.Body)
	}
}

func TestReorderingMovesNoEnvironmentsVersion(t *testing.T) {
	srv := testkit.StartServer(t)
	admin := testkit.Client(t, srv, testkit.InstanceAdminToken(t))
	p := createProject(t, admin, projectKey()).Key

	res := reorder(t, admin, p, "staging", "development", "production")
	if !status(t, "reorder", res.StatusCode(), res.Body, http.StatusOK) {
		return
	}
	// The rename was based on the version read before the reorder, and is
	// not refused for it: the order belongs to the project.
	renamed := do(admin.UpdateEnvironmentWithResponse(t.Context(), p, "development",
		&management.UpdateEnvironmentParams{IfMatch: ifMatch(1)}, management.EnvironmentPatch{Name: ptr("Dev")}))
	if renamed.JSON200 == nil || renamed.JSON200.SortOrder != 2 || renamed.JSON200.Version != 2 {
		t.Errorf("PATCH = %d %s", renamed.StatusCode(), renamed.Body)
	}
}

func TestReorderingIsRecordedOnceAndAnUnchangedOrderNotAtAll(t *testing.T) {
	pool := testkit.FreshPool(t)
	srv := testkit.StartServer(t, testkit.WithPool(pool))
	admin := testkit.Client(t, srv, testkit.Bootstrap(t, pool))
	project := createProjectAsCreated(t, admin, "mobile")
	p, ctx := project.Key, t.Context()

	same := reorder(t, admin, p, "development", "staging", "production")
	status(t, "the same order", same.StatusCode(), same.Body, http.StatusOK)
	moved := reorder(t, admin, p, "production", "staging", "development")
	status(t, "a new order", moved.StatusCode(), moved.Body, http.StatusOK)
	refused := reorder(t, admin, p, "production")
	assertProblem(t, "a partial order", refused.StatusCode(), refused.Body, http.StatusUnprocessableEntity, "invalid_environment_order")

	action := []string{"environments.reordered"}
	entries := do(admin.ListProjectAuditEntriesWithResponse(ctx, p, &management.ListProjectAuditEntriesParams{Action: &action})).JSON200
	if entries == nil {
		t.Fatal("the audit log was not listed")
	}
	if len(entries.Items) != 1 {
		t.Fatalf("entries = %+v, want the one reorder", entries.Items)
	}
	e := entries.Items[0]
	if e.Entity.Kind != "project" || e.Entity.Id != project.Id.String() || e.Entity.Key != p || e.EnvironmentId != nil {
		t.Errorf("entity = %+v, environment %v", e.Entity, e.EnvironmentId)
	}
	if b, a := raw(e.Before), raw(e.After); b != `{"keys":["development","staging","production"]}` ||
		a != `{"keys":["production","staging","development"]}` {
		t.Errorf("before %s, after %s", b, a)
	}
}

func TestAnOrderNamesEveryEnvironmentOnce(t *testing.T) {
	srv := testkit.StartServer(t)
	admin := testkit.Client(t, srv, testkit.InstanceAdminToken(t))
	p := createProject(t, admin, projectKey()).Key

	res := reorder(t, admin, p, "production", "qa", "production")
	pr := assertProblem(t, "a wrong set", res.StatusCode(), res.Body, http.StatusUnprocessableEntity, "invalid_environment_order")
	type found struct{ pointer, code, key string }
	var got []found
	if pr.Errors != nil {
		for _, v := range *pr.Errors {
			key := ""
			if v.Params != nil {
				key, _ = (*v.Params)["key"].(string)
			}
			got = append(got, found{v.Pointer, v.Code, key})
		}
	}
	want := []found{
		{"/keys/1", "unknown_environment", ""},
		{"/keys/2", "duplicate_environment", ""},
		{"/keys", "missing_environment", "development"},
		{"/keys", "missing_environment", "staging"},
	}
	if !slices.Equal(got, want) {
		t.Errorf("violations = %+v, want %+v", got, want)
	}
	empty := do(admin.ReorderEnvironmentsWithResponse(t.Context(), p, management.EnvironmentOrder{Keys: []string{}}))
	pr = assertProblem(t, "no keys", empty.StatusCode(), empty.Body, http.StatusUnprocessableEntity, "invalid_environment_order")
	if pr.Errors == nil || len(*pr.Errors) != 3 {
		t.Errorf("no keys: violations = %v, want each environment missing", pr.Errors)
	}
	if keys := environmentKeys(t, admin, p); !slices.Equal(keys, []string{"development", "staging", "production"}) {
		t.Errorf("environments = %v, want the defaults' order kept", keys)
	}
}

func TestReorderingNeedsThePermissionCreatingAnEnvironmentNeeds(t *testing.T) {
	srv := testkit.StartServer(t)
	admin := testkit.Client(t, srv, testkit.InstanceAdminToken(t))
	project := createProject(t, admin, projectKey())
	pool := testkit.Pool(t)
	viewer := testkit.Client(t, srv, testkit.ProjectToken(t, pool, projectIDOf(project), access.RoleViewer))
	maintainer := testkit.Client(t, srv, testkit.ProjectToken(t, pool, projectIDOf(project), access.RoleMaintainer))
	p := project.Key

	res := reorder(t, viewer, p, "production", "staging", "development")
	pr := assertProblem(t, "a viewer reorders", res.StatusCode(), res.Body, http.StatusForbidden, "forbidden")
	if pr.Permission == nil || *pr.Permission != "environment.manage" {
		t.Errorf("permission = %v, want environment.manage", pr.Permission)
	}
	res = reorder(t, maintainer, p, "production", "staging", "development")
	status(t, "a maintainer reorders", res.StatusCode(), res.Body, http.StatusOK)
	missing := reorder(t, admin, "nope", "production")
	assertProblem(t, "an unknown project", missing.StatusCode(), missing.Body, http.StatusNotFound, "not_found")
}

func TestAnEnvironmentKeyedOrderIsStillAddressed(t *testing.T) {
	srv := testkit.StartServer(t)
	admin := testkit.Client(t, srv, testkit.InstanceAdminToken(t))
	p := createProject(t, admin, projectKey()).Key

	created := do(admin.CreateEnvironmentWithResponse(t.Context(), p, management.EnvironmentCreate{Key: "order", Name: "Order"}))
	if !status(t, "create", created.StatusCode(), created.Body, http.StatusCreated) {
		return
	}
	got := do(admin.GetEnvironmentWithResponse(t.Context(), p, "order"))
	if got.JSON200 == nil || got.JSON200.Key != "order" {
		t.Errorf("GET = %d %s", got.StatusCode(), got.Body)
	}
	renamed := do(admin.UpdateEnvironmentWithResponse(t.Context(), p, "order",
		&management.UpdateEnvironmentParams{IfMatch: ifMatch(1)}, management.EnvironmentPatch{Name: ptr("Orders")}))
	status(t, "PATCH", renamed.StatusCode(), renamed.Body, http.StatusOK)
	deleted := do(admin.DeleteEnvironmentWithResponse(t.Context(), p, "order", &management.DeleteEnvironmentParams{IfMatch: ifMatch(2)}))
	status(t, "DELETE", deleted.StatusCode(), deleted.Body, http.StatusNoContent)
}
