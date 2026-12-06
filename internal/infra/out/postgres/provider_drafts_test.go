package postgres_test

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/azverinus/flagnetic/internal/domain/identity"
	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	pgidentity "github.com/azverinus/flagnetic/internal/infra/out/postgres/identity"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// beforeProviderDrafts is the last migration before auth providers had a
// preset, an icon and the time they were enabled.
const beforeProviderDrafts = 73

func wantProvider(t *testing.T, store *pgidentity.Store, slug string, icon identity.Icon, enabledAt *time.Time) identity.Provider {
	t.Helper()
	p, err := store.Provider(t.Context(), slug)
	if err != nil {
		t.Fatal(err)
	}
	if p.Preset != "" || p.Icon != icon || !p.Complete() {
		t.Errorf("%s: preset %q, icon %q, missing %v; want no preset, %q and nothing missing", slug, p.Preset, p.Icon, p.Missing(), icon)
	}
	if (p.EnabledAt == nil) != (enabledAt == nil) || enabledAt != nil && !p.EnabledAt.Equal(*enabledAt) {
		t.Errorf("%s: enabled at %v, want %v", slug, p.EnabledAt, enabledAt)
	}
	return p
}

// A provider that was there before the upgrade gets its kind's icon, and
// counts as enabled since it last changed, which a later edit does not move.
func TestProvidersFromBeforeDraftsAreGivenAnIconAndTheTimeTheyWereEnabled(t *testing.T) {
	pool, err := pgxpool.New(t.Context(), testkit.EmptyDatabase(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if _, err := postgres.Migrate(t.Context(), pool, upTo(t, beforeProviderDrafts)); err != nil {
		t.Fatal(err)
	}
	at := testkit.Start
	testkit.SeedProviderOfPreviousRelease(t, pool, "keycloak", "oidc", true, at)
	testkit.SeedProviderOfPreviousRelease(t, pool, "entra", "saml", true, at)
	testkit.SeedProviderOfPreviousRelease(t, pool, "okta", "oidc", false, at)

	if _, err := postgres.Migrate(t.Context(), pool, postgres.Migrations()); err != nil {
		t.Fatal(err)
	}
	for _, slug := range []string{"keycloak", "entra", "okta"} {
		testkit.RenameProviderAsPreviousRelease(t, pool, slug, "Renamed", at.Add(time.Hour))
	}
	store := pgidentity.NewStore(pool)
	wantProvider(t, store, "keycloak", identity.IconKey, &at)
	wantProvider(t, store, "entra", identity.IconShield, &at)
	wantProvider(t, store, "okta", identity.IconKey, nil)
}

// While an upgrade rolls out, a replica of the previous release still adds
// providers, without the columns it does not know. They read as a provider
// this release added, and an edit by this release settles what they read as.
func TestAProviderThePreviousReleaseAddsDuringAnUpgradeReadsAsAnyOther(t *testing.T) {
	pool := migrated(t, testkit.EmptyDatabase(t))
	at := testkit.Start
	testkit.SeedProviderOfPreviousRelease(t, pool, "keycloak", "oidc", true, at)
	testkit.SeedProviderOfPreviousRelease(t, pool, "entra", "saml", false, at)
	store := pgidentity.NewStore(pool)
	wantProvider(t, store, "entra", identity.IconShield, nil)
	p := wantProvider(t, store, "keycloak", identity.IconKey, &at)

	p.DisplayName, p.UpdatedAt, p.Version = "Renamed", at.Add(time.Hour), p.Version+1
	if err := store.UpdateProvider(t.Context(), p); err != nil {
		t.Fatal(err)
	}
	wantProvider(t, store, "keycloak", identity.IconKey, &at)
}
