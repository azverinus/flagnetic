package workspace

import (
	"context"

	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/domain/workspace"
)

// EnvironmentReorderer stores the order of a project's environments.
type EnvironmentReorderer interface {
	ProjectLocker
	// Environments returns the project's environments by sort order.
	Environments(ctx context.Context, project workspace.ProjectID) ([]workspace.Environment, error)
	// SetSortOrders stores the sort order of each of envs.
	SetSortOrders(ctx context.Context, envs []workspace.Environment) error
}

// ReorderEnvironments puts a project's environments in an order of the
// member's choosing, which every list of them follows.
type ReorderEnvironments struct {
	tx    Transactor
	store EnvironmentReorderer
	rec   Recorder
}

// NewReorderEnvironments returns the handler.
func NewReorderEnvironments(tx Transactor, store EnvironmentReorderer, rec Recorder) *ReorderEnvironments {
	return &ReorderEnvironments{tx: tx, store: store, rec: rec}
}

// ReorderEnvironmentsCommand lists every environment of Project by key, in
// the order they are to be listed.
type ReorderEnvironmentsCommand struct {
	Project workspace.ProjectID
	Keys    []string
	Request governance.Request
}

// Handle writes the order in one unit of work with one audit entry and
// returns the environments in it; the order the project already has stores
// and records nothing. It runs under the project's row lock, which creating
// and deleting an environment take too, so the keys are judged against the
// environments as they are when the order is written.
func (h *ReorderEnvironments) Handle(ctx context.Context, cmd ReorderEnvironmentsCommand) ([]workspace.Environment, error) {
	var out []workspace.Environment
	err := h.tx.Within(ctx, func(ctx context.Context) error {
		p, err := lockProject(ctx, h.store, cmd.Project)
		if err != nil {
			return err
		}
		before, err := h.store.Environments(ctx, cmd.Project)
		if err != nil {
			return err
		}
		after, changed, err := workspace.Reorder(before, cmd.Keys)
		if err != nil {
			return err
		}
		out = after
		if !changed {
			return nil
		}
		if err := h.store.SetSortOrders(ctx, after); err != nil {
			return err
		}
		return h.rec.record(ctx, h.rec.now(), cmd.Request, governance.Record{
			Project: p.ID, Action: "environments.reordered", Entity: projectEntity(p),
			Before: map[string]any{"keys": environmentKeys(before)}, After: map[string]any{"keys": environmentKeys(after)},
		})
	})
	return out, err
}

func environmentKeys(envs []workspace.Environment) []string {
	out := make([]string, len(envs))
	for i, e := range envs {
		out[i] = e.Key
	}
	return out
}
