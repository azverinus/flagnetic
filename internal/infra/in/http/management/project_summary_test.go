package management_test

import (
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	openapi_types "github.com/oapi-codegen/runtime/types"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/delivery"
	"github.com/azverinus/flagnetic/internal/domain/experiments"
	"github.com/azverinus/flagnetic/internal/domain/workspace"
	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	pgdelivery "github.com/azverinus/flagnetic/internal/infra/out/postgres/delivery"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// projectSummary reads the project's summary as c, failing unless it is
// answered.
func projectSummary(t *testing.T, c *management.ClientWithResponses, project string) management.ProjectSummary {
	t.Helper()
	res := do(c.GetProjectSummaryWithResponse(t.Context(), project))
	if res.JSON200 == nil {
		t.Fatalf("GET /projects/%s/summary = %d: %s", project, res.StatusCode(), res.Body)
	}
	return *res.JSON200
}

// environmentSummary returns the figures of environment in s.
func environmentSummary(t *testing.T, s management.ProjectSummary, environment string) management.EnvironmentSummary {
	t.Helper()
	for _, e := range s.Environments {
		if e.Key == environment {
			return e
		}
	}
	t.Fatalf("no environment %s in the summary %+v", environment, s.Environments)
	return management.EnvironmentSummary{}
}

// staleFlagCount counts every stale flag the project's stale-flag list
// lists, page by page.
func staleFlagCount(t *testing.T, c *management.ClientWithResponses, project string) int {
	t.Helper()
	n := 0
	params := management.ListStaleFlagsParams{Limit: ptr(200)}
	for {
		res := do(c.ListStaleFlagsWithResponse(t.Context(), project, &params))
		if res.JSON200 == nil {
			t.Fatalf("GET stale-flags = %d: %s", res.StatusCode(), res.Body)
		}
		n += len(res.JSON200.Items)
		if res.JSON200.NextCursor == nil {
			return n
		}
		params.Cursor = res.JSON200.NextCursor
	}
}

// acceptedKeys counts the keys of environment the key list shows as
// accepted now: active, or rotated and still in their overlap.
func acceptedKeys(t *testing.T, c *management.ClientWithResponses, project, environment string) int {
	t.Helper()
	n := 0
	for _, k := range sdkKeys(t, c, project, environment) {
		if k.Status == management.SdkKeyStatusActive || k.Status == management.SdkKeyStatusRotating {
			n++
		}
	}
	return n
}

// rulesetVersion reads the version of environment's ruleset as c.
func rulesetVersion(t *testing.T, c *management.ClientWithResponses, project, environment string) int64 {
	t.Helper()
	res := do(c.GetEnvironmentRulesetWithResponse(t.Context(), project, environment))
	if res.StatusCode() != http.StatusOK {
		t.Fatalf("GET …/%s/ruleset = %d: %s", environment, res.StatusCode(), res.Body)
	}
	v, err := strconv.ParseInt(strings.Trim(res.HTTPResponse.Header.Get("ETag"), `"`), 10, 64)
	if err != nil {
		t.Fatalf("ruleset ETag %q: %v", res.HTTPResponse.Header.Get("ETag"), err)
	}
	return v
}

// seeSDK records in the SDK inventory that an SDK named name used key at
// at, as the SDK API does on a request.
func seeSDK(t *testing.T, key management.CreatedSdkKey, environment openapi_types.UUID, name string, at time.Time) {
	t.Helper()
	sighting := delivery.Sight(delivery.SDKKey{
		ID: id.FromBytes[delivery.SDKKey](key.Key.Id), Environment: id.FromBytes[workspace.Environment](environment),
	}, delivery.SDKIdentity{Name: name, Version: "1.0.0", Platform: "linux"}, "", 0, at)
	if err := pgdelivery.NewStore(testkit.Pool(t)).RecordInventory(t.Context(), sighting); err != nil {
		t.Fatal(err)
	}
}

func TestTheProjectSummaryCountsWhatEachListLists(t *testing.T) {
	start := time.Date(2026, time.June, 1, 12, 0, 0, 0, time.UTC)
	c := clock.NewFake(start)
	srv := testkit.StartServer(t, testkit.WithClock(c))
	admin := testkit.Client(t, srv, testkit.InstanceAdminToken(t))
	p := createProject(t, admin, projectKey())

	// Flags: two permanent, two temporary of which one is past its
	// removal and so stale, and one archived.
	removal := start.Add(time.Hour)
	for key, lifetime := range map[string]management.Lifetime{
		"checkout_title": management.LifetimePermanent, "banner": management.LifetimePermanent,
		"new_search": management.LifetimeTemporary, "archived_one": management.LifetimePermanent,
	} {
		createFlag(t, admin, p.Key, management.FlagCreate{Key: key, Name: key, Type: management.FlagTypeString, Lifetime: ptr(lifetime),
			Variations: variations("a", `"A"`, "b", `"B"`, "c", `"C"`)})
	}
	createFlag(t, admin, p.Key, management.FlagCreate{Key: "expired", Name: "Expired", Type: management.FlagTypeBoolean,
		Lifetime: ptr(management.LifetimeTemporary), ExpectedRemovalAt: &removal})
	if res := do(admin.ArchiveFlagWithResponse(t.Context(), p.Key, "archived_one", &management.ArchiveFlagParams{IfMatch: ifMatch(1)})); res.StatusCode() != http.StatusOK {
		t.Fatalf("archive = %d: %s", res.StatusCode(), res.Body)
	}
	// On in production: banner; on in staging: banner and new_search; an
	// archived flag never counts.
	mustPut(t, admin, p.Key, "banner", "production", 1, management.FlagConfigurationPut{On: true, OffVariation: "a", Fallthrough: "b"})
	mustPut(t, admin, p.Key, "banner", "staging", 1, management.FlagConfigurationPut{On: true, OffVariation: "a", Fallthrough: "b"})
	mustPut(t, admin, p.Key, "new_search", "staging", 1, management.FlagConfigurationPut{On: true, OffVariation: "a", Fallthrough: "b"})

	// Experiments: a draft, two running of which only "held" has a rule (in
	// production, on, and in staging, off), a stopped one and an archived
	// one.
	f := experimentFixture{srv: srv, admin: admin, project: p}
	for _, key := range []string{"draft_one", "held", "unheld", "stopped_one", "archived_exp"} {
		createExperiment(t, admin, p.Key, startableExperiment(key))
	}
	mustStart(t, admin, p.Key, "held", 1)
	mustStart(t, admin, p.Key, "unheld", 1)
	putInStatus(t, f, "stopped_one", experiments.StatusStopped)
	putInStatus(t, f, "archived_exp", experiments.StatusArchived)
	mustPut(t, admin, p.Key, "checkout_title", "production", 1, holding("held"))
	off := holding("held")
	off.On = false
	mustPut(t, admin, p.Key, "checkout_title", "staging", 1, off)

	for _, key := range []string{"beta_users", "staff"} {
		createSegment(t, admin, p.Key, management.SegmentCreate{Key: key, Name: key})
	}

	// SDK keys in production: two active, one revoked, one rotated whose
	// overlap ends before the summary is read (its replacement active),
	// and below one rotated with an overlap still running.
	envID := environmentID(t, admin, p.Key, "production")
	server := mustCreateSDKKey(t, admin, p.Key, "production", management.SdkKeyCreate{Name: "server", Kind: "server"})
	client := mustCreateSDKKey(t, admin, p.Key, "production", management.SdkKeyCreate{Name: "web", Kind: "client"})
	revoked := mustCreateSDKKey(t, admin, p.Key, "production", management.SdkKeyCreate{Name: "revoked", Kind: "server"})
	revoke(t, admin, p.Key, "production", revoked.Key.Id.String())
	expired := mustCreateSDKKey(t, admin, p.Key, "production", management.SdkKeyCreate{Name: "old", Kind: "server"})
	rotate(t, admin, p.Key, "production", expired.Key.Id.String(), ptr(int64(60)))
	rotating := mustCreateSDKKey(t, admin, p.Key, "production", management.SdkKeyCreate{Name: "rotating", Kind: "server"})

	// The inventory: two server SDKs and one client SDK seen within the
	// day, one server SDK seen 25 hours ago.
	c.Advance(2 * time.Hour)
	now := c.Now()
	rotate(t, admin, p.Key, "production", rotating.Key.Id.String(), ptr(int64(3600)))
	seeSDK(t, server, envID, "go", now.Add(-time.Hour))
	seeSDK(t, server, envID, "java", now.Add(-23*time.Hour))
	seeSDK(t, client, envID, "js", now.Add(-time.Minute))
	seeSDK(t, server, envID, "python", now.Add(-25*time.Hour))

	// Change requests: one open by the admin, one draft; a maintainer may
	// decide the open one, a viewer none, its author none.
	cr := createChangeRequest(t, admin, p.Key, management.ChangeRequestCreate{
		Kind: management.ChangeRequestCreateKindFlagConfiguration, Flag: ptr("banner"), Environment: ptr("production"),
		Title: "Switch banner off", Proposed: ptr(configurationInput(management.FlagConfigurationPut{OffVariation: "a", Fallthrough: "b"})),
	})
	if res := openChangeRequest(t, admin, p.Key, cr); res.StatusCode() != http.StatusOK {
		t.Fatalf("open = %d: %s", res.StatusCode(), res.Body)
	}
	createChangeRequest(t, admin, p.Key, management.ChangeRequestCreate{
		Kind: management.ChangeRequestCreateKindFlagConfiguration, Flag: ptr("banner"), Environment: ptr("staging"),
		Title: "A draft", Proposed: ptr(configurationInput(management.FlagConfigurationPut{OffVariation: "a", Fallthrough: "b"})),
	})
	maintainer := testkit.Client(t, srv, testkit.GrantedToken(t, testkit.Pool(t), projectIDOf(p), access.RoleMaintainer))
	viewer := testkit.Client(t, srv, testkit.GrantedToken(t, testkit.Pool(t), projectIDOf(p), access.RoleViewer))

	s := projectSummary(t, maintainer, p.Key)
	if want := (management.FlagCounts{Total: 4, Temporary: 2, Stale: 1, Archived: 1}); s.Flags != want {
		t.Errorf("flags = %+v, want %+v", s.Flags, want)
	}
	if n := staleFlagCount(t, admin, p.Key); s.Flags.Stale != n {
		t.Errorf("stale = %d, the stale-flag list lists %d", s.Flags.Stale, n)
	}
	if want := (management.ExperimentCounts{Draft: 1, Running: 2, Stopped: 1, Archived: 1}); s.Experiments != want {
		t.Errorf("experiments = %+v, want %+v", s.Experiments, want)
	}
	if s.Segments != 2 {
		t.Errorf("segments = %d, want 2", s.Segments)
	}
	if s.ChangeRequestsAwaitingMe != 1 {
		t.Errorf("change requests awaiting a maintainer = %d, want 1", s.ChangeRequestsAwaitingMe)
	}
	if want := (management.SdksSeen{Server: 2, Client: 1}); s.SdksSeen24h != want {
		t.Errorf("SDKs seen = %+v, want %+v", s.SdksSeen24h, want)
	}

	var keys []string
	for _, e := range s.Environments {
		keys = append(keys, e.Key)
	}
	if got := strings.Join(keys, ","); got != "development,staging,production" {
		t.Errorf("environments = %s, want them in environment order", got)
	}
	production, staging, development := environmentSummary(t, s, "production"), environmentSummary(t, s, "staging"),
		environmentSummary(t, s, "development")
	if production.FlagsOn != 2 || staging.FlagsOn != 2 || development.FlagsOn != 0 {
		t.Errorf("flags on = production %d, staging %d, development %d, want 2, 2, 0",
			production.FlagsOn, staging.FlagsOn, development.FlagsOn)
	}
	if production.ExperimentsRunning != 1 || staging.ExperimentsRunning != 1 || development.ExperimentsRunning != 0 {
		t.Errorf("experiments running = production %d, staging %d, development %d, want 1, 1, 0",
			production.ExperimentsRunning, staging.ExperimentsRunning, development.ExperimentsRunning)
	}
	if want := acceptedKeys(t, admin, p.Key, "production"); production.SdkKeys != want {
		t.Errorf("production's SDK keys = %d, the list shows %d accepted", production.SdkKeys, want)
	}
	if want := (management.SdksSeen{Server: 2, Client: 1}); production.SdksSeen24h != want || staging.SdksSeen24h != (management.SdksSeen{}) {
		t.Errorf("SDKs seen = production %+v, staging %+v", production.SdksSeen24h, staging.SdksSeen24h)
	}
	for _, e := range s.Environments {
		if v := rulesetVersion(t, admin, p.Key, e.Key); e.RulesetVersion != v {
			t.Errorf("%s: ruleset version = %d, the ruleset is %d", e.Key, e.RulesetVersion, v)
		}
	}
	// Every write above happened at start; the clock moved on since.
	if !production.LastChangedAt.Equal(start) {
		t.Errorf("production last changed at %v, want %v", production.LastChangedAt, start)
	}

	// Only those the viewer could decide await them: none.
	if got := projectSummary(t, viewer, p.Key); got.ChangeRequestsAwaitingMe != 0 || got.Flags != s.Flags {
		t.Errorf("as a viewer: awaiting %d, flags %+v", got.ChangeRequestsAwaitingMe, got.Flags)
	}
	// The author awaits no decision of their own.
	if got := projectSummary(t, admin, p.Key); got.ChangeRequestsAwaitingMe != 0 {
		t.Errorf("as the author: awaiting %d, want 0", got.ChangeRequestsAwaitingMe)
	}
	// A project token never decides.
	token := testkit.Client(t, srv, testkit.ProjectToken(t, testkit.Pool(t), projectIDOf(p), access.RoleMaintainer))
	if got := projectSummary(t, token, p.Key); got.ChangeRequestsAwaitingMe != 0 {
		t.Errorf("as a project token: awaiting %d, want 0", got.ChangeRequestsAwaitingMe)
	}
}

func TestTheProjectSummaryNeedsProjectRead(t *testing.T) {
	srv := testkit.StartServer(t)
	admin := testkit.Client(t, srv, testkit.InstanceAdminToken(t))
	p := createProject(t, admin, projectKey())
	stranger := testkit.Client(t, srv, testkit.MemberToken(t, testkit.Pool(t)))
	res := do(stranger.GetProjectSummaryWithResponse(t.Context(), p.Key))
	assertProblem(t, "a summary for someone without a grant", res.StatusCode(), res.Body, http.StatusForbidden, "forbidden")
	missing := do(admin.GetProjectSummaryWithResponse(t.Context(), "absent"))
	assertProblem(t, "a summary of an unknown project", missing.StatusCode(), missing.Body, http.StatusNotFound, "not_found")
}

func TestAnEnvironmentsRulesetLastChangedWhenItsVersionMovedOn(t *testing.T) {
	start := time.Date(2026, time.June, 1, 12, 0, 0, 0, time.UTC)
	c := clock.NewFake(start)
	srv := testkit.StartServer(t, testkit.WithClock(c))
	admin := testkit.Client(t, srv, testkit.InstanceAdminToken(t))
	p := createProject(t, admin, projectKey())

	// Nothing changed a ruleset yet: each changed last when it was created.
	for _, e := range projectSummary(t, admin, p.Key).Environments {
		if !e.LastChangedAt.Equal(start) {
			t.Errorf("%s last changed at %v, want its creation at %v", e.Key, e.LastChangedAt, start)
		}
	}
	c.Advance(time.Hour)
	stringFlag(t, admin, p.Key, "banner")
	c.Advance(time.Hour)
	mustPut(t, admin, p.Key, "banner", "production", 1, management.FlagConfigurationPut{On: true, OffVariation: "a", Fallthrough: "b"})
	c.Advance(time.Hour)
	created := do(admin.CreateEnvironmentWithResponse(t.Context(), p.Key, management.EnvironmentCreate{Key: "qa", Name: "QA"}))
	if created.JSON201 == nil {
		t.Fatalf("POST environments = %d: %s", created.StatusCode(), created.Body)
	}
	if !created.JSON201.CreatedAt.Equal(start.Add(3 * time.Hour)) {
		t.Errorf("qa created at %v, want %v", created.JSON201.CreatedAt, start.Add(3*time.Hour))
	}

	s := projectSummary(t, admin, p.Key)
	want := map[string]time.Time{
		"development": start.Add(time.Hour), "staging": start.Add(time.Hour), "production": start.Add(2 * time.Hour),
	}
	for env, at := range want {
		if got := environmentSummary(t, s, env).LastChangedAt; !got.Equal(at) {
			t.Errorf("%s last changed at %v, want %v", env, got, at)
		}
	}
	// A new environment's ruleset holds the project's flags from its
	// creation.
	if got := environmentSummary(t, s, "qa").LastChangedAt; got.Before(start.Add(3 * time.Hour)) {
		t.Errorf("qa last changed at %v, before its creation", got)
	}
}

func TestAProjectCountsItsFlagsAndEnvironmentsAndAnEnvironmentItsCreation(t *testing.T) {
	start := time.Date(2026, time.June, 1, 12, 0, 0, 0, time.UTC)
	c := clock.NewFake(start)
	srv := testkit.StartServer(t, testkit.WithClock(c))
	admin := testkit.Client(t, srv, testkit.InstanceAdminToken(t))
	a, b := createProject(t, admin, projectKey()), createProject(t, admin, projectKey())
	if a.FlagCount != 0 || a.EnvironmentCount != 3 {
		t.Errorf("a new project counts %d flags and %d environments, want 0 and 3", a.FlagCount, a.EnvironmentCount)
	}
	stringFlag(t, admin, a.Key, "banner")
	stringFlag(t, admin, a.Key, "search")
	stringFlag(t, admin, a.Key, "old")
	if res := do(admin.ArchiveFlagWithResponse(t.Context(), a.Key, "old", &management.ArchiveFlagParams{IfMatch: ifMatch(1)})); res.StatusCode() != http.StatusOK {
		t.Fatalf("archive = %d: %s", res.StatusCode(), res.Body)
	}
	c.Advance(time.Minute)
	if res := do(admin.CreateEnvironmentWithResponse(t.Context(), b.Key, management.EnvironmentCreate{Key: "qa", Name: "QA"})); res.JSON201 == nil {
		t.Fatalf("POST environments = %d: %s", res.StatusCode(), res.Body)
	}

	got := do(admin.GetProjectWithResponse(t.Context(), a.Key)).JSON200
	if got == nil || got.FlagCount != 2 || got.EnvironmentCount != 3 {
		t.Errorf("GET project a = %+v, want 2 flags and 3 environments", got)
	}
	list := do(admin.ListProjectsWithResponse(t.Context())).JSON200
	counts := map[string]string{}
	for _, item := range list.Items {
		counts[item.Key] = fmt.Sprintf("%d/%d", item.FlagCount, item.EnvironmentCount)
	}
	if counts[a.Key] != "2/3" || counts[b.Key] != "0/4" {
		t.Errorf("listed counts = %v, want a 2/3 and b 0/4", counts)
	}

	envs := do(admin.ListEnvironmentsWithResponse(t.Context(), b.Key)).JSON200
	for _, e := range envs.Items {
		want := start
		if e.Key == "qa" {
			want = start.Add(time.Minute)
		}
		if !e.CreatedAt.Equal(want) {
			t.Errorf("%s created at %v, want %v", e.Key, e.CreatedAt, want)
		}
	}
}

func TestTheProjectSummaryCostsBoundedQueriesWhateverTheNumberOfFlags(t *testing.T) {
	pool, queries := testkit.TracedPool(t)
	srv := testkit.StartServer(t, testkit.WithPool(pool))
	admin := testkit.Client(t, srv, testkit.InstanceAdminToken(t))
	p := createProject(t, admin, projectKey())
	for i := range 12 {
		key := fmt.Sprintf("env_%02d", i)
		if res := do(admin.CreateEnvironmentWithResponse(t.Context(), p.Key, management.EnvironmentCreate{Key: key, Name: key})); res.JSON201 == nil {
			t.Fatalf("POST environments = %d: %s", res.StatusCode(), res.Body)
		}
	}
	statements := func() (int, time.Duration) {
		projectSummary(t, admin, p.Key)
		queries.Reset()
		began := time.Now()
		s := projectSummary(t, admin, p.Key)
		took := time.Since(began)
		if len(s.Environments) != 15 {
			t.Fatalf("the summary holds %d environments, want 15", len(s.Environments))
		}
		return queries.Containing(""), took
	}
	seed := func(from, to int) {
		for i := from; i < to; i++ {
			createFlag(t, admin, p.Key, management.FlagCreate{Key: fmt.Sprintf("flag_%03d", i), Name: "Flag", Type: management.FlagTypeBoolean,
				Lifetime: ptr(management.LifetimeTemporary)})
		}
	}
	seed(0, 10)
	small, _ := statements()
	seed(10, 500)
	large, took := statements()
	t.Logf("a summary of 15 environments and 500 flags: %d statements in %v", large, took)
	// Flags are judged a batch at a time, so a large project costs a few
	// statements more per batch, never one per flag.
	if large > small+6 {
		t.Errorf("a summary of 10 flags costs %d statements, of 500 flags %d", small, large)
	}
}

func TestANewEnvironmentAnswersTheCreationTimeItIsReadWith(t *testing.T) {
	// A clock finer than the database's microseconds, as Linux's is.
	c := clock.NewFake(time.Date(2026, time.June, 1, 12, 0, 0, 123456789, time.UTC))
	srv := testkit.StartServer(t, testkit.WithClock(c))
	admin := testkit.Client(t, srv, testkit.InstanceAdminToken(t))
	p := createProject(t, admin, projectKey())
	created := do(admin.CreateEnvironmentWithResponse(t.Context(), p.Key, management.EnvironmentCreate{Key: "qa", Name: "QA"}))
	if created.JSON201 == nil {
		t.Fatalf("POST environments = %d: %s", created.StatusCode(), created.Body)
	}
	got := do(admin.GetEnvironmentWithResponse(t.Context(), p.Key, "qa")).JSON200
	if got == nil || *got != *created.JSON201 {
		t.Errorf("GET = %+v, POST answered %+v", got, created.JSON201)
	}
}
