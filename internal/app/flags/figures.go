package flags

import (
	"context"

	"github.com/azverinus/flagnetic/internal/domain/flags"
	"github.com/azverinus/flagnetic/internal/domain/workspace"
)

// FlagFigures are what a project's summary shows of its flags and
// segments.
type FlagFigures struct {
	// Total counts the flags that are not archived, Temporary those of
	// them that are temporary, Stale those of them the stale-flag list
	// lists.
	Total, Temporary, Stale int
	Archived                int
	Segments                int
	// On counts the flags that are not archived and on, by environment
	// key; an environment with none is absent.
	On map[string]int
	// ExperimentsRunning counts the running experiments a rule serves, in
	// a configuration on or off of a flag that is not archived, by
	// environment key; an environment with none is absent.
	ExperimentsRunning map[string]int
}

// FigureCounter counts what the flag figures need beyond the flags that
// are not archived.
type FigureCounter interface {
	// CountArchivedFlags returns how many archived flags project has.
	CountArchivedFlags(ctx context.Context, project workspace.ProjectID) (int, error)
	// CountSegments returns how many segments project holds.
	CountSegments(ctx context.Context, project workspace.ProjectID) (int, error)
}

// CountFlagFigures counts the flag figures of a project.
type CountFlagFigures struct {
	d      StaleDeps
	counts FigureCounter
}

// NewCountFlagFigures returns the handler.
func NewCountFlagFigures(d StaleDeps, counts FigureCounter) *CountFlagFigures {
	return &CountFlagFigures{d: d, counts: counts}
}

// Handle returns project's flag figures, all read on one view. Staleness is
// judged as ListStaleFlags judges it, from the same facts, so the count is
// what the stale-flag list lists; flags are read in batches and each owner
// is asked about once, so the reads grow with the batches and the distinct
// owners, never with the flags.
func (h *CountFlagFigures) Handle(ctx context.Context, project workspace.ProjectID) (FlagFigures, error) {
	now := h.d.Clock.Now().UTC()
	out := FlagFigures{On: map[string]int{}, ExperimentsRunning: map[string]int{}}
	err := h.d.Snapshots.Snapshot(ctx, func(ctx context.Context) error {
		var err error
		if out.Archived, err = h.counts.CountArchivedFlags(ctx, project); err != nil {
			return err
		}
		if out.Segments, err = h.counts.CountSegments(ctx, project); err != nil {
			return err
		}
		j, err := newStaleJudge(ctx, h.d, project, now)
		if err != nil {
			return err
		}
		held := map[string]map[string]bool{}
		for after := ""; ; {
			batch, err := h.d.Store.UnarchivedFlags(ctx, project, after, staleBatch)
			if err != nil {
				return err
			}
			if err = j.addEvaluations(ctx, h.d.Evaluations, batch); err != nil {
				return err
			}
			for _, v := range batch {
				s, err := j.staleness(ctx, h.d.Owners, v, now)
				if err != nil {
					return err
				}
				out.add(v, s, j.running, held)
			}
			if len(batch) < staleBatch {
				break
			}
			after = batch[len(batch)-1].Flag.Key
		}
		for env, keys := range held {
			out.ExperimentsRunning[env] = len(keys)
		}
		return nil
	})
	return out, err
}

// add counts v, judged s, into f, and adds to held the running experiments
// its rules serve, by environment key.
func (f *FlagFigures) add(v FlagView, s flags.Staleness, running map[string]bool, held map[string]map[string]bool) {
	f.Total++
	if v.Flag.Lifetime == flags.Temporary {
		f.Temporary++
	}
	if len(s.Reasons) > 0 {
		f.Stale++
	}
	for _, c := range v.Configurations {
		if c.Configuration.On {
			f.On[c.Environment]++
		}
		for _, r := range c.Configuration.Rules {
			if r.Serve.Kind != flags.ServeExperiment || !running[r.Serve.Experiment] {
				continue
			}
			if held[c.Environment] == nil {
				held[c.Environment] = map[string]bool{}
			}
			held[c.Environment][r.Serve.Experiment] = true
		}
	}
}

// FlagCounter counts projects' flags.
type FlagCounter interface {
	// UnarchivedFlagCounts returns how many flags that are not archived
	// each of projects has; a project with none is absent.
	UnarchivedFlagCounts(ctx context.Context, projects []workspace.ProjectID) (map[workspace.ProjectID]int, error)
}

// CountProjectFlags counts the flags of projects.
type CountProjectFlags struct{ store FlagCounter }

// NewCountProjectFlags returns the handler.
func NewCountProjectFlags(store FlagCounter) *CountProjectFlags {
	return &CountProjectFlags{store: store}
}

// Handle returns how many flags that are not archived each of projects
// has, in one read whatever their number.
func (h *CountProjectFlags) Handle(ctx context.Context, projects []workspace.ProjectID) (map[workspace.ProjectID]int, error) {
	return h.store.UnarchivedFlagCounts(ctx, projects)
}
