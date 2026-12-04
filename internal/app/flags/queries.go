package flags

import (
	"context"
	"slices"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/flags"
	"github.com/azverinus/flagnetic/internal/domain/workspace"
	"github.com/azverinus/flagnetic/internal/shared/clock"
)

// GetFlag reads a flag with its configuration in every environment.
type GetFlag struct {
	snapshots   Snapshotter
	store       FlagReader
	evaluations LastEvaluations
}

// NewGetFlag returns the handler.
func NewGetFlag(snapshots Snapshotter, store FlagReader, evaluations LastEvaluations) *GetFlag {
	return &GetFlag{snapshots: snapshots, store: store, evaluations: evaluations}
}

// Handle returns project's flag with key, or not_found. The definition and
// the configurations are read in one snapshot, so they are never those of a
// flag deleted and created again in between.
func (h *GetFlag) Handle(ctx context.Context, project workspace.ProjectID, key string) (FlagView, error) {
	var v FlagView
	err := h.snapshots.Snapshot(ctx, func(ctx context.Context) error {
		f, err := h.store.FlagByKey(ctx, project, key)
		if err != nil {
			return flagNotFound(err)
		}
		configs, err := h.store.Configurations(ctx, f.ID)
		if err != nil {
			return err
		}
		v = FlagView{Flag: f, Configurations: configs}
		v.LastEvaluated, err = lastEvaluated(ctx, h.evaluations, f.ID)
		return err
	})
	return v, err
}

// FlagSort is the order flags are listed in.
type FlagSort string

// The orders flags are listed in: by key or by name in byte order, or by
// the last change to the definition, the most recent first; ties by key.
const (
	SortByKey     FlagSort = "key"
	SortByName    FlagSort = "name"
	SortByUpdated FlagSort = "updated"
)

// StateFilter is a flag state flags are listed by within one environment.
type StateFilter string

// The flag states flags are listed by: on, off, with rules whether on or
// off, with a rule serving a rollout, with a rule serving an experiment.
const (
	StateOn      StateFilter = "on"
	StateOff     StateFilter = "off"
	StateRules   StateFilter = "rules"
	StateRollout StateFilter = "rollout"
	// StateExperiment lists the flags with a rule serving an experiment.
	StateExperiment StateFilter = "experiment"
)

// FlagCursor is where a page of flags starts: after the flag with these
// key, name and last change, in the page's order.
type FlagCursor struct {
	Key       string
	Name      string
	UpdatedAt time.Time
}

// cursorAfter returns the cursor after f.
func cursorAfter(f flags.Flag) FlagCursor {
	return FlagCursor{Key: f.Key, Name: f.Name, UpdatedAt: f.UpdatedAt}
}

// FlagPage asks for one page of a project's flags.
type FlagPage struct {
	// Text is contained in the key or the name of every flag listed,
	// ignoring case; "" for any.
	Text string
	// Types, Tags and Owners, when not empty, list the flags of one of the
	// types, carrying one of the tags and owned by one of the members.
	Types  []flags.Type
	Tags   []string
	Owners []access.MemberID
	// Archived lists the archived flags instead of the others.
	Archived bool
	// Environment is the key of the environment States are judged in; ""
	// for none. States list the flags in any of them there; empty for any.
	Environment string
	States      []StateFilter
	// DiffersBetween are the keys of two environments every listed flag's
	// configurations differ between in what their rulesets carry; nil for
	// no comparison.
	DiffersBetween *[2]string
	// Stale lists only the flags stale for some reason, as ListStaleFlags
	// judges them.
	Stale bool
	// StaleReasons lists only the flags stale for any of these reasons,
	// Stale or not; none filters nothing.
	StaleReasons []flags.StaleReason
	Sort         FlagSort
	// After is where the page starts, nil for the first.
	After *FlagCursor
	Limit int
}

// FlagState is what a flag's configuration in one environment serves at
// a glance.
type FlagState struct {
	Environment string
	On          bool
	HasRules    bool
	HasRollout  bool
	// HasExperiment is true when a rule serves an experiment.
	HasExperiment bool
	// LastEvaluatedAt is when an SDK last evaluated the flag in the
	// environment, nil when none ever did.
	LastEvaluatedAt *time.Time
}

// ListedFlag is a flag's definition with its flag state in every
// environment, by the environments' order, and the reasons it is stale for.
type ListedFlag struct {
	Flag         flags.Flag
	States       []FlagState
	StaleReasons []flags.StaleReason
}

// FlagListPage is one page of a project's flags.
type FlagListPage struct {
	Flags []ListedFlag
	// Next is where the next page starts, nil on the last.
	Next *FlagCursor
	// Total counts the flags the page's filters list, on every page.
	Total int
}

// FlagQuery is what the store lists: FlagPage with its environments
// found.
type FlagQuery struct {
	Project  workspace.ProjectID
	Text     string
	Types    []flags.Type
	Tags     []string
	Owners   []access.MemberID
	Archived bool
	// In is the environment States are judged in, nil for no state filter.
	In     *workspace.EnvironmentID
	States []StateFilter
	// Compared are the two environments whose configurations a comparison
	// reads, nil for none.
	Compared *[2]workspace.EnvironmentID
	Sort     FlagSort
	After    *FlagCursor
	// Limit is how many flags the store answers at most, 0 for every one.
	Limit int
}

// QueriedFlag is a flag the store lists, with its configurations in the
// two environments the query compares when it compares two.
type QueriedFlag struct {
	ListedFlag
	Compared [2]flags.Configuration
}

// FlagLister lists a project's flags.
type FlagLister interface {
	// Flags calls each with the flags q lists, in q's order, until each
	// answers false or the flags run out, all in one query.
	Flags(ctx context.Context, q FlagQuery, each func(QueriedFlag) bool) error
	// CountListedFlags returns how many flags q lists, its cursor and limit
	// aside; q compares no environments.
	CountListedFlags(ctx context.Context, q FlagQuery) (int, error)
	// FlagConfigurations returns the configuration of each of fs in every
	// environment, by the environments' order, in one query.
	FlagConfigurations(ctx context.Context, fs []flags.FlagID) (map[flags.FlagID][]flags.EnvironmentConfiguration, error)
}

// ListFlagsDeps are what ListFlags reads: the flags, the environments a
// page names, and what judging a flag stale reads from other contexts.
type ListFlagsDeps struct {
	Snapshots    Snapshotter
	Environments Environments
	Store        FlagLister
	Evaluations  LastEvaluations
	Summaries    SummaryDays
	Experiments  RunningExperiments
	Owners       OwnerJudge
	Clock        clock.Clock
}

// ListFlags lists a project's flags a page at a time.
type ListFlags struct{ d ListFlagsDeps }

// NewListFlags returns the handler.
func NewListFlags(d ListFlagsDeps) *ListFlags { return &ListFlags{d: d} }

// Handle returns one page of project's flags, the cursor of the next and
// how many flags the filters list. Paging by the sort's own values, a flag
// created meanwhile never shifts a page. Everything is read in one
// snapshot, in a number of queries that grows with neither the page nor
// the project's flags.
//
// The database filters and counts what it can judge; a comparison and the
// stale filter are judged here, since only the domain knows what a ruleset
// carries and why a flag is stale, so then every flag the database filters
// is read, judged and counted, and the page cut from them after the
// cursor. Every listed flag is judged stale or not as ListStaleFlags
// judges it, from the same facts.
func (h *ListFlags) Handle(ctx context.Context, project workspace.ProjectID, p FlagPage) (FlagListPage, error) {
	now := h.d.Clock.Now().UTC()
	if len(p.StaleReasons) > 0 {
		p.Stale = true
	}
	q := FlagQuery{
		Project: project, Text: p.Text, Types: p.Types, Tags: p.Tags, Owners: p.Owners, Archived: p.Archived,
		States: p.States, Sort: p.Sort,
	}
	var out FlagListPage
	err := h.d.Snapshots.Snapshot(ctx, func(ctx context.Context) error {
		if len(p.States) > 0 || p.Environment != "" || p.DiffersBetween != nil {
			if err := h.findEnvironments(ctx, project, p, &q); err != nil {
				return err
			}
		}
		var (
			page []ListedFlag
			err  error
		)
		// An archived flag is never stale, so there is nothing to judge.
		if p.Stale && p.Archived {
			out.Flags = []ListedFlag{}
			return nil
		}
		if q.Compared != nil || p.Stale {
			page, out.Total, err = h.judged(ctx, q, p, now)
		} else {
			page, out.Total, err = h.counted(ctx, q, p, now)
		}
		if err != nil || len(page) <= p.Limit {
			out.Flags = page
			return err
		}
		out.Flags = page[:p.Limit]
		next := cursorAfter(out.Flags[p.Limit-1].Flag)
		out.Next = &next
		return nil
	})
	return out, err
}

// counted reads up to one more flag than the page holds after its cursor,
// and counts every flag q lists, the database judging both.
func (h *ListFlags) counted(ctx context.Context, q FlagQuery, p FlagPage, now time.Time) ([]ListedFlag, int, error) {
	total, err := h.d.Store.CountListedFlags(ctx, q)
	if err != nil {
		return nil, 0, err
	}
	q.After, q.Limit = p.After, p.Limit+1
	page := []ListedFlag{}
	err = h.d.Store.Flags(ctx, q, func(f QueriedFlag) bool {
		page = append(page, f.ListedFlag)
		return true
	})
	if err != nil {
		return nil, 0, err
	}
	return page, total, h.judge(ctx, q.Project, page[:min(len(page), p.Limit)], now)
}

// judged reads every flag q lists, keeps those whose compared
// configurations differ in what their rulesets carry and, for a stale page,
// those stale, and returns their number and up to one more than the page
// holds after its cursor.
func (h *ListFlags) judged(ctx context.Context, q FlagQuery, p FlagPage, now time.Time) ([]ListedFlag, int, error) {
	var all []ListedFlag
	err := h.d.Store.Flags(ctx, q, func(f QueriedFlag) bool {
		if q.Compared == nil || !f.Compared[0].SameRuleset(f.Compared[1]) {
			all = append(all, f.ListedFlag)
		}
		return true
	})
	if err != nil {
		return nil, 0, err
	}
	if p.Stale {
		if err = h.judge(ctx, q.Project, all, now); err != nil {
			return nil, 0, err
		}
		all = slices.DeleteFunc(all, func(f ListedFlag) bool { return !p.listsStale(f.StaleReasons) })
	}
	page := []ListedFlag{}
	for _, f := range all {
		if p.After == nil || p.After.precedes(p.Sort, f.Flag) {
			page = append(page, f)
			if len(page) > p.Limit {
				break
			}
		}
	}
	if !p.Stale {
		err = h.judge(ctx, q.Project, page[:min(len(page), p.Limit)], now)
	}
	return page, len(all), err
}

// judge sets in each of fs when it was last evaluated in each environment
// and why it is stale, reading the facts of all of them at once.
func (h *ListFlags) judge(ctx context.Context, project workspace.ProjectID, fs []ListedFlag, now time.Time) error {
	if len(fs) == 0 {
		return nil
	}
	ids := make([]flags.FlagID, len(fs))
	for i, f := range fs {
		ids[i] = f.Flag.ID
	}
	configs, err := h.d.Store.FlagConfigurations(ctx, ids)
	if err != nil {
		return err
	}
	j, err := newStaleJudge(ctx, judgeReaders{
		evaluations: h.d.Evaluations, summaries: h.d.Summaries, experiments: h.d.Experiments, owners: h.d.Owners,
	}, project, now)
	if err != nil {
		return err
	}
	views := make([]FlagView, len(fs))
	for i, f := range fs {
		views[i] = FlagView{Flag: f.Flag, Configurations: configs[f.Flag.ID]}
	}
	if err = j.addFacts(ctx, views); err != nil {
		return err
	}
	for i, v := range views {
		fs[i].StaleReasons = j.staleness(v, now).Reasons
		for k, st := range fs[i].States {
			if at, ok := v.LastEvaluated[st.Environment]; ok {
				fs[i].States[k].LastEvaluatedAt = &at
			}
		}
	}
	return nil
}

// listsStale reports whether a flag stale for reasons is one p's stale
// filter lists: stale for some reason and, when p names reasons, for one of
// them.
func (p FlagPage) listsStale(reasons []flags.StaleReason) bool {
	if len(p.StaleReasons) == 0 {
		return len(reasons) > 0
	}
	return slices.ContainsFunc(reasons, func(r flags.StaleReason) bool { return slices.Contains(p.StaleReasons, r) })
}

// precedes reports whether c comes before f in the order of sort, as the
// database orders a page: keys and names in byte order, the most recent
// change first, ties by key.
func (c FlagCursor) precedes(sort FlagSort, f flags.Flag) bool {
	switch sort {
	case SortByName:
		if f.Name != c.Name {
			return f.Name > c.Name
		}
		return f.Key > c.Key
	case SortByUpdated:
		if !f.UpdatedAt.Equal(c.UpdatedAt) {
			return f.UpdatedAt.Before(c.UpdatedAt)
		}
		return f.Key < c.Key
	default:
		return f.Key > c.Key
	}
}

// findEnvironments sets in q the environments p names by key, or answers
// not_found for one project does not have.
func (h *ListFlags) findEnvironments(ctx context.Context, project workspace.ProjectID, p FlagPage, q *FlagQuery) error {
	envs, err := h.d.Environments.Environments(ctx, project)
	if err != nil {
		return err
	}
	find := func(key string) (workspace.EnvironmentID, error) {
		for _, e := range envs {
			if e.Key == key {
				return e.ID, nil
			}
		}
		return workspace.EnvironmentID{}, errEnvironmentNotFound
	}
	if p.Environment != "" {
		var in workspace.EnvironmentID
		if in, err = find(p.Environment); err != nil {
			return err
		}
		if len(p.States) > 0 {
			q.In = &in
		}
	}
	if p.DiffersBetween != nil {
		var compared [2]workspace.EnvironmentID
		for i, key := range p.DiffersBetween {
			if compared[i], err = find(key); err != nil {
				return err
			}
		}
		q.Compared = &compared
	}
	return nil
}
