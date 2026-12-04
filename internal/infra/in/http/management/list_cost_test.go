package management_test

import (
	"fmt"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// pageCost returns how many statements serving one page of list costs,
// once a first request has warmed what the server caches, checking the page
// holds want entries.
func pageCost(t *testing.T, queries *testkit.QueryLog, name string, want int, list func() int) int {
	t.Helper()
	list()
	queries.Reset()
	if got := list(); got != want {
		t.Fatalf("%s: a page holds %d, want %d", name, got, want)
	}
	return queries.Containing("")
}

// A page of the flags of a project of 500, owned by five members a hundred
// flags each so a larger page names more owners, costs the statements a
// page of 5 does, whether it is filtered by state, by what differs between
// two environments or by staleness, and on any page: every flag's stale
// reasons and the total are read in a few statements, never one a flag or
// an owner.
func TestAPageOfFlagsCostsTheSameWhateverItsSize(t *testing.T) {
	pool, queries := testkit.TracedPool(t)
	c := clock.NewFake(testkit.Start)
	srv := testkit.StartServer(t, testkit.WithPool(pool), testkit.WithClock(c))
	admin := testkit.Client(t, srv, testkit.InstanceAdminToken(t))
	p := createProject(t, admin, projectKey())
	owners := make([]access.MemberID, 5)
	for i := range owners {
		m := testkit.NewMember(t, pool)
		testkit.Grant(t, pool, projectIDOf(p), m.ID, access.RoleDeveloper)
		owners[i] = m.ID
	}
	removal := c.Now().Add(time.Hour)
	for i := range 500 {
		create := management.FlagCreate{Key: fmt.Sprintf("flag_%03d", i), Type: management.FlagTypeBoolean, Name: fmt.Sprintf("Flag %03d", i),
			Owner: uuidOf(owners[i*len(owners)/500])}
		// Three in five are temporary flags past their expected removal
		// once the clock moves on, so stale.
		if i%5 < 3 {
			create.Lifetime, create.ExpectedRemovalAt = ptr(management.LifetimeTemporary), &removal
		}
		createFlag(t, admin, p.Key, create)
		if i%2 == 0 {
			mustPut(t, admin, p.Key, create.Key, "production", 1, management.FlagConfigurationPut{On: true, OffVariation: "false", Fallthrough: "true"})
		}
	}
	c.Advance(2 * time.Hour)

	for name, params := range map[string]management.ListFlagsParams{
		"plain":     {},
		"by state":  {Environment: ptr("production"), State: &[]management.ListFlagsParamsState{"on"}},
		"differing": {DiffersBetween: &[]string{"staging", "production"}},
		"stale":     {Stale: ptr(true)},
		"by name":   {Stale: ptr(true), Sort: ptr(management.ListFlagsParamsSortName)},
	} {
		cost := func(limit int, cursor *string) (int, *string) {
			params.Limit, params.Cursor = ptr(limit), cursor
			var next *string
			n := pageCost(t, queries, name, limit, func() int {
				res := do(admin.ListFlagsWithResponse(t.Context(), p.Key, &params))
				if res.JSON200 == nil {
					t.Fatalf("%s: GET flags = %d %s", name, res.StatusCode(), res.Body)
				}
				next = res.JSON200.NextCursor
				return len(res.JSON200.Items)
			})
			return n, next
		}
		small, next := cost(5, nil)
		if large, _ := cost(200, nil); large != small {
			t.Errorf("%s: a page of 5 costs %d statements, a page of 200 %d", name, small, large)
		}
		if later, _ := cost(5, next); later != small {
			t.Errorf("%s: the first page of 5 costs %d statements, the second %d", name, small, later)
		}
	}
}

// A page of 50 experiments, each held by an environment and running past
// its expected end, costs the statements a page of 5 does, filtered or not:
// what holds each and the total are read in a few statements.
func TestAPageOfExperimentsCostsTheSameWhateverItsSize(t *testing.T) {
	pool, queries := testkit.TracedPool(t)
	c := clock.NewFake(time.Date(2027, time.January, 20, 12, 0, 0, 0, time.UTC))
	srv := testkit.StartServer(t, testkit.WithPool(pool), testkit.WithClock(c))
	admin := testkit.Client(t, srv, testkit.InstanceAdminToken(t))
	p := createProject(t, admin, projectKey())
	stringFlag(t, admin, p.Key, "checkout_title")
	keys := make([]string, 50)
	for i := range keys {
		keys[i] = fmt.Sprintf("exp_%02d", i)
		createExperiment(t, admin, p.Key, startableExperiment(keys[i]))
	}
	mustPut(t, admin, p.Key, "checkout_title", "staging", 1, holding(keys...))
	for _, k := range keys {
		mustStart(t, admin, p.Key, k, 1)
	}
	c.Advance(14 * 24 * time.Hour)

	for name, params := range map[string]management.ListExperimentsParams{
		"plain":           {},
		"by environment":  {Environment: &[]string{"staging"}},
		"needs attention": {NeedsAttention: ptr(true)},
	} {
		cost := func(limit int) int {
			params.Limit = ptr(limit)
			return pageCost(t, queries, name, limit, func() int {
				res := do(admin.ListExperimentsWithResponse(t.Context(), p.Key, &params))
				if res.JSON200 == nil {
					t.Fatalf("%s: GET experiments = %d %s", name, res.StatusCode(), res.Body)
				}
				if res.JSON200.Total != len(keys) {
					t.Errorf("%s: total %d, want %d", name, res.JSON200.Total, len(keys))
				}
				return len(res.JSON200.Items)
			})
		}
		if small, large := cost(5), cost(50); small != large {
			t.Errorf("%s: a page of 5 costs %d statements, a page of 50 %d", name, small, large)
		}
	}
}
