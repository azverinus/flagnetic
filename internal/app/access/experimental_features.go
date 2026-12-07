package access

import (
	"context"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// ErrExperimentalFeatureNotFound answers a name no experimental feature has.
var ErrExperimentalFeatureNotFound = apperrors.NotFound("not_found", "no experimental feature has this name")

// PasskeyHolder is a member who holds passkeys, and what else of theirs the
// access context keeps that could sign them in.
type PasskeyHolder struct {
	Member access.Member
	// PasswordSetAt is when they set the password they hold, nil for none.
	PasswordSetAt *time.Time
	// Passkeys is how many passkeys they hold, at least one.
	Passkeys int
}

// FeatureUsers tells who uses the experimental features.
type FeatureUsers interface {
	// PasskeyHolders returns every member who holds a passkey, whatever their
	// status.
	PasskeyHolders(ctx context.Context) ([]PasskeyHolder, error)
}

// IdentitiesOfMembers is what the access context asks of the identity context
// about many members at once.
type IdentitiesOfMembers interface {
	// IdentitiesOf returns the identities each of members holds, whether or
	// not their auth provider is enabled; a member who holds none is left out.
	IdentitiesOf(ctx context.Context, members []access.MemberID) (map[access.MemberID][]access.IdentityMethod, error)
}

// FeatureStatus is an experimental feature as an instance admin sees it.
type FeatureStatus struct {
	Feature access.ExperimentalFeature
	Enabled bool
	// Members is how many members hold a way in that belongs to the feature,
	// whatever their status and whether or not it is on.
	Members int
	// WithoutOtherWayIn is how many of them are active and would have no
	// usable way in with the feature off.
	WithoutOtherWayIn int
}

// FeatureUse counts who uses the experimental features.
type FeatureUse struct {
	users      FeatureUsers
	identities IdentitiesOfMembers
	ways       *WaysIn
}

// NewFeatureUse returns the service.
func NewFeatureUse(users FeatureUsers, identities IdentitiesOfMembers, ways *WaysIn) *FeatureUse {
	return &FeatureUse{users: users, identities: identities, ways: ways}
}

// status returns f as settings have it, with the members who use it.
func (u *FeatureUse) status(ctx context.Context, settings access.AuthSettings, f access.ExperimentalFeature) (FeatureStatus, error) {
	out := FeatureStatus{Feature: f, Enabled: settings.Features.Has(f)}
	if f != access.FeaturePasskeys {
		return out, nil
	}
	holders, err := u.users.PasskeyHolders(ctx)
	if err != nil || len(holders) == 0 {
		return out, err
	}
	members := make([]access.MemberID, len(holders))
	for i, h := range holders {
		members[i] = h.Member.ID
	}
	identities, err := u.identities.IdentitiesOf(ctx, members)
	if err != nil {
		return out, err
	}
	out.Members = len(holders)
	settings.Features = settings.Features.With(f, false)
	for _, h := range holders {
		// Neither a deactivated member nor an invited one signs in with what
		// they hold, so the feature takes nothing from them.
		if h.Member.Status == access.MemberActive &&
			!u.ways.judge(h.Member, h.PasswordSetAt, identities[h.Member.ID], h.Passkeys, settings).HoldsUsableWayIn() {
			out.WithoutOtherWayIn++
		}
	}
	return out, nil
}

// ListExperimentalFeatures answers every experimental feature.
type ListExperimentalFeatures struct {
	settings AuthSettingsReader
	use      *FeatureUse
}

// NewListExperimentalFeatures returns the query.
func NewListExperimentalFeatures(settings AuthSettingsReader, use *FeatureUse) *ListExperimentalFeatures {
	return &ListExperimentalFeatures{settings: settings, use: use}
}

// Handle returns every feature, always in the same order.
func (h *ListExperimentalFeatures) Handle(ctx context.Context) ([]FeatureStatus, error) {
	settings, err := h.settings.AuthSettings(ctx)
	if err != nil {
		return nil, err
	}
	features := access.ExperimentalFeatures()
	out := make([]FeatureStatus, len(features))
	for i, f := range features {
		if out[i], err = h.use.status(ctx, settings, f); err != nil {
			return nil, err
		}
	}
	return out, nil
}

// ExperimentalFeatureStore keeps which experimental features are on, beside
// the auth settings and under their lock.
type ExperimentalFeatureStore interface {
	// LockAuthSettings returns the settings and locks them until the
	// transaction ends.
	LockAuthSettings(ctx context.Context) (access.AuthSettings, error)
	// SwitchExperimentalFeature stores whether f is on, and announces it to
	// every replica as a change of the auth settings once the transaction
	// commits.
	SwitchExperimentalFeature(ctx context.Context, f access.ExperimentalFeature, enabled bool) error
	// RevokeRefusedSessions ends, at at, every session not ended yet that the
	// settings s no longer let sign its member in, and returns how many it
	// ended.
	RevokeRefusedSessions(ctx context.Context, s access.AuthSettings, at time.Time) (int, error)
	// ForgetProofsOfPasskeyHolders makes every session of a member who holds
	// a passkey one whose member last proved who they are before before, and
	// leaves it open.
	ForgetProofsOfPasskeyHolders(ctx context.Context, before time.Time) error
}

// SwitchExperimentalFeature switches an experimental feature on or off.
type SwitchExperimentalFeature struct{ d SwitchExperimentalFeatureDeps }

// SwitchExperimentalFeatureDeps are what switching a feature works with.
type SwitchExperimentalFeatureDeps struct {
	Tx    Transactor
	Store ExperimentalFeatureStore
	Cache AuthSettingsCache
	// Ways tell whether the caller can still sign in with the feature off.
	Ways *WaysIn
	// Passkeys tell whether the instance can have passkeys.
	Passkeys PasskeyAvailability
	Use      *FeatureUse
	Audit    AuditLog
	Clock    clock.Clock
	IDs      *id.Source
}

// NewSwitchExperimentalFeature returns the handler.
func NewSwitchExperimentalFeature(d SwitchExperimentalFeatureDeps) *SwitchExperimentalFeature {
	return &SwitchExperimentalFeature{d: d}
}

// SwitchExperimentalFeatureCommand switches Feature, a name, on behalf of
// Caller.
type SwitchExperimentalFeatureCommand struct {
	Feature string
	Enabled bool
	Caller  access.Caller
	Request governance.Request
}

// Handle switches the feature, records experimental_feature.enabled or
// experimental_feature.disabled, and returns it as switched; a feature that is
// so already changes and records nothing. Only a session does it.
//
// Switching off works at once and deletes nothing: it ends the sessions the
// feature opened, the caller's own included, and records how many in
// sessions_revoked, while passkeys wait to be switched on again. It is refused
// access.ErrNoWayInWithoutFeature to a caller it would leave without a usable
// way in. Switching passkeys off lets a password sign in alone, so it takes a
// session that proved recently who its member is:
// access.ErrReauthenticationRequired otherwise.
//
// Switching on brings back what was kept. Passkeys held or required from
// before are asked for again, so switching them on is refused
// base_url_required while the instance can have none: whoever owes one could
// not sign in. Until then a password alone proved who a passkey holder is, so
// none of their sessions counts as recently authenticated any more: whoever
// learned the password could remove the passkey from one.
func (h *SwitchExperimentalFeature) Handle(ctx context.Context, cmd SwitchExperimentalFeatureCommand) (FeatureStatus, error) {
	feature, ok := access.ParseExperimentalFeature(cmd.Feature)
	if !ok {
		return FeatureStatus{}, ErrExperimentalFeatureNotFound
	}
	if cmd.Caller.Member == nil || cmd.Caller.Session == nil {
		return FeatureStatus{}, access.ErrSessionRequired
	}
	var (
		out     FeatureStatus
		changed bool
	)
	err := h.d.Tx.Within(ctx, func(ctx context.Context) error {
		settings, err := h.d.Store.LockAuthSettings(ctx)
		if err != nil {
			return err
		}
		if changed = settings.Features.Has(feature) != cmd.Enabled; changed {
			settings.Features = settings.Features.With(feature, cmd.Enabled)
			if err = h.change(ctx, cmd, feature, settings); err != nil {
				return err
			}
		}
		// Counted before the commit: the answer cannot fail once the change is
		// made.
		out, err = h.d.Use.status(ctx, settings, feature)
		return err
	})
	if err != nil {
		return FeatureStatus{}, err
	}
	if changed {
		h.d.Cache.Forget()
	}
	return out, nil
}

// change makes the change after describes, in the unit of work ctx carries,
// which holds the settings locked.
func (h *SwitchExperimentalFeature) change(ctx context.Context, cmd SwitchExperimentalFeatureCommand, feature access.ExperimentalFeature,
	after access.AuthSettings,
) error {
	now := h.d.Clock.Now()
	if err := h.check(ctx, cmd, feature, after, now); err != nil {
		return err
	}
	if err := h.d.Store.SwitchExperimentalFeature(ctx, feature, cmd.Enabled); err != nil {
		return err
	}
	if cmd.Enabled && feature == access.FeaturePasskeys {
		if err := h.d.Store.ForgetProofsOfPasskeyHolders(ctx, now.Add(-access.RecentAuthentication)); err != nil {
			return err
		}
	}
	action, recorded := "experimental_feature.enabled", map[string]any{"enabled": cmd.Enabled}
	if !cmd.Enabled {
		action = "experimental_feature.disabled"
		revoked, err := h.d.Store.RevokeRefusedSessions(ctx, after, now)
		if err != nil {
			return err
		}
		if revoked > 0 {
			recorded["sessions_revoked"] = revoked
		}
	}
	return recordAll(ctx, h.d.Audit, h.d.IDs, now, cmd.Request, governance.Record{
		Action: action,
		Entity: governance.Entity{Kind: "experimental_feature", ID: string(feature), Key: string(feature)},
		Before: map[string]any{"enabled": !cmd.Enabled},
		After:  recorded,
	})
}

// check refuses a switch that would lock somebody out, or that the caller must
// prove first who they are for.
func (h *SwitchExperimentalFeature) check(ctx context.Context, cmd SwitchExperimentalFeatureCommand, feature access.ExperimentalFeature,
	after access.AuthSettings, now time.Time,
) error {
	if cmd.Enabled {
		if feature != access.FeaturePasskeys {
			return nil
		}
		return h.checkAddress(ctx, after)
	}
	if feature == access.FeaturePasskeys && !cmd.Caller.Session.RecentlyAuthenticated(now) {
		return access.ErrReauthenticationRequired
	}
	kept, err := h.d.Ways.keptUnder(ctx, cmd.Caller, after)
	if err == nil && !kept {
		return access.ErrNoWayInWithoutFeature
	}
	return err
}

// checkAddress refuses switching passkeys on under after while the instance
// can have none and somebody would be asked for one.
func (h *SwitchExperimentalFeature) checkAddress(ctx context.Context, after access.AuthSettings) error {
	unavailable := h.d.Passkeys.Available()
	if unavailable == nil {
		return nil
	}
	if after.PasskeyRequired == access.PasskeyRequiredOff {
		holders, err := h.d.Use.users.PasskeyHolders(ctx)
		if err != nil || len(holders) == 0 {
			return err
		}
	}
	return errBaseURLRequiredForPasskeys.WithCause(unavailable)
}
