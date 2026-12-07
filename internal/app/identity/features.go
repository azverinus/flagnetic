package identity

import (
	"context"

	"github.com/azverinus/flagnetic/internal/domain/identity"
)

// Features tells which experimental features are on. The access context keeps
// them, beside the auth settings.
type Features interface {
	// FeaturesOn returns the features in force, from the replica's copy of the
	// auth settings. A unit of work that holds the settings judges by those it
	// holds instead.
	FeaturesOn(ctx context.Context) (identity.FeaturesOn, error)
}

// IdentityHolders tells who holds identities.
type IdentityHolders interface {
	// MembersWithIdentityAt returns the members who hold an identity at one of
	// providers, each once.
	MembersWithIdentityAt(ctx context.Context, providers []identity.ProviderID) ([]identity.MemberID, error)
}

// FeatureProviders answers what switching an experimental feature asks about
// the auth providers that belong to it. It reads in the unit of work its
// context carries: creating, editing, enabling, disabling and deleting a
// provider take the auth settings' lock first, so whoever holds it knows that
// no provider of a feature comes, goes, or is enabled or disabled until they
// are done.
type FeatureProviders struct {
	store   ProviderStore
	holders IdentityHolders
}

// NewFeatureProviders returns the service.
func NewFeatureProviders(store ProviderStore, holders IdentityHolders) *FeatureProviders {
	return &FeatureProviders{store: store, holders: holders}
}

// of returns the providers that belong to f, enabled or not.
func (s *FeatureProviders) of(ctx context.Context, f identity.Feature) ([]identity.Provider, error) {
	all, err := s.store.Providers(ctx)
	if err != nil {
		return nil, err
	}
	var out []identity.Provider
	for _, p := range all {
		if p.Feature() == f {
			out = append(out, p)
		}
	}
	return out, nil
}

// Slugs returns the slugs of the providers that belong to f, enabled or not.
func (s *FeatureProviders) Slugs(ctx context.Context, f identity.Feature) ([]string, error) {
	providers, err := s.of(ctx, f)
	out := make([]string, len(providers))
	for i, p := range providers {
		out[i] = p.Slug
	}
	return out, err
}

// Members returns the members who hold an identity at a provider that belongs
// to f, enabled or not, each once.
func (s *FeatureProviders) Members(ctx context.Context, f identity.Feature) ([]identity.MemberID, error) {
	providers, err := s.of(ctx, f)
	if err != nil || len(providers) == 0 {
		return nil, err
	}
	ids := make([]identity.ProviderID, len(providers))
	for i, p := range providers {
		ids[i] = p.ID
	}
	return s.holders.MembersWithIdentityAt(ctx, ids)
}

// CheckSwitchOff refuses switching f off where disabling its providers would
// be refused, provider_in_use naming what in used_by: an enforced domain sends
// people to one of them, or no other provider works while local login is
// disabled. rules are what the settings, locked and with f still on, ask of
// the provider with a slug.
func (s *FeatureProviders) CheckSwitchOff(ctx context.Context, f identity.Feature, rules func(slug string) SettingsOfProvider) error {
	providers, err := s.of(ctx, f)
	if err != nil || len(providers) == 0 {
		return err
	}
	together := rules(providers[0].Slug)
	for _, p := range providers[1:] {
		together.EnforcedDomains = append(together.EnforcedDomains, rules(p.Slug).EnforcedDomains...)
	}
	uses, err := settingsUses(ctx, s.store, together, providers...)
	if err != nil || len(uses) == 0 {
		return err
	}
	return providerInUse("people are sent to the auth providers of this feature: lift the enforcement of their domains, or enable local login or another provider, first", uses)
}
