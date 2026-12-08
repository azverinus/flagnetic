package identity

import (
	"context"
	"log/slog"
	"slices"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/domain/identity"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// UnlinkAllDeps are what unlinking every identity of a member works with.
type UnlinkAllDeps struct {
	Providers  ProviderStore
	Identities LinkStore
	Mappings   MappingStore
	Access     ProviderAccess
	Audit      AuditLog
	Clock      clock.Clock
	IDs        *id.Source
	Logger     *slog.Logger
}

func (d UnlinkAllDeps) now() time.Time { return d.Clock.Now().UTC().Truncate(time.Microsecond) }

// UnlinkAll unlinks the identities of a member whom the access context has
// take back their account from whoever created them. It acts in the unit of
// work its context carries.
type UnlinkAll struct{ d UnlinkAllDeps }

// NewUnlinkAll returns the service.
func NewUnlinkAll(d UnlinkAllDeps) *UnlinkAll { return &UnlinkAll{d: d} }

// HoldProviders holds, until the unit of work ends, the providers member holds
// an identity at.
func (h *UnlinkAll) HoldProviders(ctx context.Context, member identity.MemberID) error {
	return holdProvidersOf(ctx, h.d.Providers, h.d.Identities, member)
}

// holdProvidersOf holds, until the unit of work ends, the providers member
// holds an identity at and those with the slugs also, all in the order of
// their slugs, so that two units of work holding several never wait on each
// other.
func holdProvidersOf(ctx context.Context, providers ProviderStore, identities LinkStore, member identity.MemberID, also ...string) error {
	held, err := identities.MemberIdentities(ctx, member)
	if err != nil {
		return err
	}
	slugs := slices.Clone(also)
	for _, i := range held {
		slugs = append(slugs, i.ProviderSlug)
	}
	slices.Sort(slugs)
	for _, slug := range slices.Compact(slugs) {
		if _, err = lockProvider(ctx, providers, slug); err != nil {
			return err
		}
	}
	return nil
}

// Handle unlinks every identity of member but keep (zero to keep none),
// whether or not its provider is enabled or its experimental feature on, and
// returns how many it unlinked. What a provider brought the member goes with
// their last identity there, as when one is unlinked by hand, and
// identity.unlinked records each in the name of req's actor. No way in is kept
// for them: the caller knows of another. The caller holds the member, has
// ended their sessions, and held the providers with HoldProviders before; a
// provider linked to since is held here, as late as that is.
func (h *UnlinkAll) Handle(ctx context.Context, member identity.MemberID, email string, keep identity.ID, req governance.Request) (int, error) {
	held, err := h.d.Identities.MemberIdentities(ctx, member)
	if err != nil {
		return 0, err
	}
	unlinked := 0
	for len(held) > 0 {
		i := slices.IndexFunc(held, func(i LinkedIdentity) bool { return i.ID != keep })
		if i < 0 {
			break
		}
		unlinking := held[i]
		held = slices.Delete(held, i, i+1)
		if err = h.unlink(ctx, unlinking, held, email, req); err != nil {
			return 0, err
		}
		unlinked++
	}
	return unlinked, nil
}

// unlink unlinks unlinking from its member, who holds remaining besides.
func (h *UnlinkAll) unlink(ctx context.Context, unlinking LinkedIdentity, remaining []LinkedIdentity, email string, req governance.Request) error {
	p, err := lockProvider(ctx, h.d.Providers, unlinking.ProviderSlug)
	if err != nil {
		return err
	}
	if err = h.d.Identities.DeleteIdentity(ctx, unlinking.ID); err != nil {
		return err
	}
	var taken takenBack
	if !slices.ContainsFunc(remaining, func(i LinkedIdentity) bool { return i.Provider == p.ID }) {
		deps := GroupMappingDeps{Access: h.d.Access, Logger: h.d.Logger}
		if taken, err = takeBackAccess(ctx, h.d.Mappings, deps, p, unlinking.Member, req.ID); err != nil {
			return err
		}
	}
	entry, err := governance.NewEntry(id.New[governance.Entry](h.d.IDs), h.d.now(), req, unlinkedRecord(unlinking, email, taken))
	if err != nil {
		return err
	}
	return h.d.Audit.Record(ctx, entry)
}

// unlinkedRecord is the audit record of i unlinked from its member, whose
// email is email, with what was taken back.
func unlinkedRecord(i LinkedIdentity, email string, taken takenBack) governance.Record {
	return governance.Record{
		Action: "identity.unlinked",
		Entity: governance.Entity{Kind: "identity", ID: i.ID.String(), Key: i.ProviderSlug},
		Before: map[string]any{
			"provider": i.ProviderSlug, "subject": i.Subject, "member_id": i.Member.String(), "member_email": email,
		},
		After: taken.values(),
	}
}

// takeBackAccess takes back what p, which the unit of work holds, brought
// member, who holds no identity there any more: the groups they claimed, and
// the access its mappings gave them for those groups and for being known to
// it. What the provider's SCIM groups give stays.
func takeBackAccess(ctx context.Context, mappings MappingStore, deps GroupMappingDeps, p identity.Provider, member identity.MemberID, requestID string,
) (takenBack, error) {
	var (
		taken takenBack
		err   error
	)
	if taken.GroupClaimRemoved, err = mappings.DeleteGroupClaim(ctx, p.ID, member); err != nil {
		return taken, err
	}
	mapped, err := mappings.GroupMappings(ctx, p.ID)
	if err != nil {
		return taken, err
	}
	membership, err := mappings.MembershipOf(ctx, p.ID, member)
	if err != nil {
		return taken, err
	}
	change, err := deps.replaceAccess(ctx, p, member, mapped, membership, governance.Actor{}, requestID)
	taken.AccessRevoked, taken.KeptInstanceAdmin = change.Revoked, change.KeptInstanceAdmin
	return taken, err
}
