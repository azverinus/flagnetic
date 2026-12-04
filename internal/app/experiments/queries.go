package experiments

import (
	"context"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/experiments"
	"github.com/azverinus/flagnetic/internal/domain/workspace"
	"github.com/azverinus/flagnetic/internal/shared/clock"
)

// GetExperiment reads an experiment.
type GetExperiment struct{ store Reader }

// NewGetExperiment returns the handler.
func NewGetExperiment(store Reader) *GetExperiment { return &GetExperiment{store: store} }

// Handle returns project's experiment with key, or not_found.
func (h *GetExperiment) Handle(ctx context.Context, project workspace.ProjectID, key string) (experiments.Experiment, error) {
	e, err := h.store.ExperimentByKey(ctx, project, key)
	return e, experimentNotFound(err)
}

// ExperimentFilter narrows a list of experiments; every field given applies.
type ExperimentFilter struct {
	// Text lists the experiments whose key or name contains it, ignoring
	// case; "" for any.
	Text string
	// Statuses lists the experiments in one of those statuses; empty for
	// any.
	Statuses []experiments.Status
	// Flags lists the experiments comparing the flag with one of those
	// keys; empty for any.
	Flags []string
	// Owners lists the experiments owned by one of those members; empty for
	// any.
	Owners []access.MemberID
	// Tags lists the experiments carrying one of those tags, matched
	// exactly; empty for any.
	Tags []string
	// IncludeArchived lists archived experiments too. They are hidden
	// otherwise, unless Statuses asks for them.
	IncludeArchived bool
	// PastExpectedEnd lists only the running experiments past their
	// expected end, from the UTC day after it.
	PastExpectedEnd bool
	// AwaitingCodeRemoval lists only the stopped experiments whose flag an
	// SDK evaluated after the stop, on one of the last
	// AwaitingCodeRemovalDays UTC days, in some environment.
	AwaitingCodeRemoval bool
	// Environments lists the experiments held by one of the environments
	// with those keys: a rule of the flag's configuration there serves the
	// experiment, whether the flag is on or off. Empty for any.
	Environments []string
	// NeedsAttention lists only the experiments PastExpectedEnd or
	// AwaitingCodeRemoval would list, and those with an active alert nobody
	// acknowledged.
	NeedsAttention bool
}

// AwaitingCodeRemovalDays is how many UTC days, today included, an SDK's
// evaluation of a stopped experiment's flag keeps it awaiting code removal: a
// week covers a release cycle, so code that is gone from every deployed
// version stops being reported within one.
const AwaitingCodeRemovalDays = 7

// ExperimentPage asks for one page of a project's experiments, by key in
// byte order.
type ExperimentPage struct {
	ExperimentFilter
	// After is the key the page starts after, "" for the first page.
	After string
	Limit int
}

// Holding is where an experiment is served and what about it is active.
type Holding struct {
	// Environments are the keys of the environments where a rule of the
	// flag's configuration serves the experiment, whether the flag is on
	// or off there, by the environments' order.
	Environments []string
	// ActiveAlerts counts the experiment's alerts that are active and not
	// acknowledged: an acknowledgement hides an alert until it clears.
	ActiveAlerts int
}

// ExperimentView is an experiment with what holds it.
type ExperimentView struct {
	experiments.Experiment
	Holding
}

// HoldingReader reads what holds experiments.
type HoldingReader interface {
	// Holdings returns the holding of each of es, in one query whatever
	// their number; an experiment that does not exist is absent.
	Holdings(ctx context.Context, es []experiments.ExperimentID) (map[experiments.ExperimentID]Holding, error)
}

// ExperimentLister lists experiments.
type ExperimentLister interface {
	HoldingReader
	// Experiments returns up to limit experiments of project matching
	// filter at now, ordered by key in byte order, whose key is greater
	// than after when it is not "".
	Experiments(ctx context.Context, project workspace.ProjectID, filter ExperimentFilter, now time.Time, after string, limit int,
	) ([]experiments.Experiment, error)
	// CountExperiments returns how many experiments of project match
	// filter at now.
	CountExperiments(ctx context.Context, project workspace.ProjectID, filter ExperimentFilter, now time.Time) (int, error)
}

// TagLister lists the tags experiments carry.
type TagLister interface {
	// ExperimentTags returns every tag an experiment of project carries,
	// archived ones included, each once, in byte order.
	ExperimentTags(ctx context.Context, project workspace.ProjectID) ([]string, error)
}

// ListExperimentTags lists the tags a project's experiments carry, the
// values the experiments list's tag filter can take.
type ListExperimentTags struct{ store TagLister }

// NewListExperimentTags returns the handler.
func NewListExperimentTags(store TagLister) *ListExperimentTags {
	return &ListExperimentTags{store: store}
}

// Handle returns every tag an experiment of project carries, each once, in
// byte order; none is an empty list.
func (h *ListExperimentTags) Handle(ctx context.Context, project workspace.ProjectID) ([]string, error) {
	tags, err := h.store.ExperimentTags(ctx, project)
	if err != nil {
		return nil, err
	}
	if tags == nil {
		tags = []string{}
	}
	return tags, nil
}

// Snapshotter runs reads on one consistent view of the database.
type Snapshotter interface {
	Snapshot(ctx context.Context, fn func(ctx context.Context) error) error
}

// ExperimentListPage is one page of a project's experiments.
type ExperimentListPage struct {
	Experiments []ExperimentView
	// Next is the key the next page starts after, nil on the last page.
	Next *string
	// Total counts the experiments the page's filter lists, on every page.
	Total int
}

// ListExperiments lists a project's experiments.
type ListExperiments struct {
	snapshots Snapshotter
	store     ExperimentLister
	clock     clock.Clock
}

// NewListExperiments returns the handler.
func NewListExperiments(snapshots Snapshotter, store ExperimentLister, c clock.Clock) *ListExperiments {
	return &ListExperiments{snapshots: snapshots, store: store, clock: c}
}

// Handle returns one page of project's experiments with what holds each,
// the key to start the next page after, and how many experiments the
// filter lists, read on one view in three queries whatever the page's size.
func (h *ListExperiments) Handle(ctx context.Context, project workspace.ProjectID, page ExperimentPage) (ExperimentListPage, error) {
	now := h.clock.Now().UTC()
	var out ExperimentListPage
	err := h.snapshots.Snapshot(ctx, func(ctx context.Context) error {
		list, err := h.store.Experiments(ctx, project, page.ExperimentFilter, now, page.After, page.Limit+1)
		if err != nil {
			return err
		}
		if len(list) > page.Limit {
			list = list[:page.Limit]
			next := list[page.Limit-1].Key
			out.Next = &next
		}
		if out.Total, err = h.store.CountExperiments(ctx, project, page.ExperimentFilter, now); err != nil {
			return err
		}
		out.Experiments, err = viewsOf(ctx, h.store, list)
		return err
	})
	return out, err
}

// viewsOf returns es with what holds each, read through store in one query.
func viewsOf(ctx context.Context, store HoldingReader, es []experiments.Experiment) ([]ExperimentView, error) {
	out := make([]ExperimentView, len(es))
	if len(es) == 0 {
		return out, nil
	}
	ids := make([]experiments.ExperimentID, len(es))
	for i, e := range es {
		ids[i] = e.ID
	}
	holdings, err := store.Holdings(ctx, ids)
	if err != nil {
		return nil, err
	}
	for i, e := range es {
		out[i] = ExperimentView{Experiment: e, Holding: holdings[e.ID]}
		if out[i].Environments == nil {
			out[i].Environments = []string{}
		}
	}
	return out, nil
}

// ViewExperiment reads what holds an experiment a command answers, after
// the command's unit of work.
type ViewExperiment struct{ store HoldingReader }

// NewViewExperiment returns the handler.
func NewViewExperiment(store HoldingReader) *ViewExperiment { return &ViewExperiment{store: store} }

// Handle returns e with what holds it, in one query.
func (h *ViewExperiment) Handle(ctx context.Context, e experiments.Experiment) (ExperimentView, error) {
	views, err := viewsOf(ctx, h.store, []experiments.Experiment{e})
	if err != nil {
		return ExperimentView{}, err
	}
	return views[0], nil
}

// GetAssignment answers how an experiment treats one unit.
type GetAssignment struct{ store Reader }

// NewGetAssignment returns the handler.
func NewGetAssignment(store Reader) *GetAssignment { return &GetAssignment{store: store} }

// Handle returns unitID's assignment in project's experiment with key, from
// the experiment's own fields whatever its status, or not_found. It reads no
// event and records nothing.
func (h *GetAssignment) Handle(ctx context.Context, project workspace.ProjectID, key, unitID string) (experiments.Assignment, error) {
	e, err := h.store.ExperimentByKey(ctx, project, key)
	if err != nil {
		return experiments.Assignment{}, experimentNotFound(err)
	}
	return e.Assign(unitID), nil
}

// StatusCounter counts a project's experiments by status.
type StatusCounter interface {
	// ExperimentCounts returns how many experiments of project are in each
	// status; a status with none is absent.
	ExperimentCounts(ctx context.Context, project workspace.ProjectID) (map[experiments.Status]int, error)
}

// CountExperiments counts a project's experiments by status.
type CountExperiments struct{ store StatusCounter }

// NewCountExperiments returns the handler.
func NewCountExperiments(store StatusCounter) *CountExperiments {
	return &CountExperiments{store: store}
}

// Handle returns how many of project's experiments are in each status.
func (h *CountExperiments) Handle(ctx context.Context, project workspace.ProjectID) (map[experiments.Status]int, error) {
	return h.store.ExperimentCounts(ctx, project)
}
