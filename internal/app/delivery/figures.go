package delivery

import (
	"context"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/delivery"
	"github.com/azverinus/flagnetic/internal/domain/workspace"
	"github.com/azverinus/flagnetic/internal/shared/clock"
)

// SDKsSeenWindow is how far back a project's summary counts the SDKs seen.
const SDKsSeenWindow = 24 * time.Hour

// SDKsSeen counts rows of the SDK inventory by the kind of key they used.
type SDKsSeen struct{ Server, Client int }

// RulesetState is an environment's ruleset version and when it last
// changed.
type RulesetState struct {
	Environment workspace.EnvironmentID
	Key         string
	Version     int64
	ChangedAt   time.Time
}

// EnvironmentFigures are what a project's summary shows of one
// environment's delivery.
type EnvironmentFigures struct {
	RulesetState
	// SDKKeys counts the keys accepted now.
	SDKKeys int
	// SDKsSeen counts the inventory rows last seen within SDKsSeenWindow.
	SDKsSeen SDKsSeen
}

// FigureReader reads what a project's delivery figures are counted from.
type FigureReader interface {
	// RulesetStates returns the ruleset state of every environment of
	// project, in environment order.
	RulesetStates(ctx context.Context, project workspace.ProjectID) ([]RulesetState, error)
	// ProjectSDKKeys returns every SDK key of project's environments.
	ProjectSDKKeys(ctx context.Context, project workspace.ProjectID) ([]delivery.SDKKey, error)
	// SDKsSeenSince counts the inventory rows of project's environments
	// last seen at or after since, by environment then the kind of key.
	SDKsSeenSince(ctx context.Context, project workspace.ProjectID, since time.Time,
	) (map[workspace.EnvironmentID]map[delivery.SDKKeyKind]int, error)
}

// CountDeliveryFigures counts the delivery figures of each environment of
// a project.
type CountDeliveryFigures struct {
	snapshots Snapshotter
	store     FigureReader
	clock     clock.Clock
}

// NewCountDeliveryFigures returns the handler.
func NewCountDeliveryFigures(snapshots Snapshotter, store FigureReader, c clock.Clock) *CountDeliveryFigures {
	return &CountDeliveryFigures{snapshots: snapshots, store: store, clock: c}
}

// Handle returns the figures of every environment of project, in
// environment order, read in three statements on one view. A key counts
// while it is accepted, by the rule the SDK API applies.
func (h *CountDeliveryFigures) Handle(ctx context.Context, project workspace.ProjectID) ([]EnvironmentFigures, error) {
	now := h.clock.Now()
	var out []EnvironmentFigures
	err := h.snapshots.Snapshot(ctx, func(ctx context.Context) error {
		states, err := h.store.RulesetStates(ctx, project)
		if err != nil {
			return err
		}
		keys, err := h.store.ProjectSDKKeys(ctx, project)
		if err != nil {
			return err
		}
		seen, err := h.store.SDKsSeenSince(ctx, project, now.Add(-SDKsSeenWindow))
		if err != nil {
			return err
		}
		accepted := map[workspace.EnvironmentID]int{}
		for _, k := range keys {
			if k.AcceptAt(now) == nil {
				accepted[k.Environment]++
			}
		}
		out = make([]EnvironmentFigures, len(states))
		for i, s := range states {
			kinds := seen[s.Environment]
			out[i] = EnvironmentFigures{
				RulesetState: s, SDKKeys: accepted[s.Environment],
				SDKsSeen: SDKsSeen{Server: kinds[delivery.SDKKeyServer], Client: kinds[delivery.SDKKeyClient]},
			}
		}
		return nil
	})
	return out, err
}
