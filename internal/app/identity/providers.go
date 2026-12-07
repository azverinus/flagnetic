// Package identity holds the use cases of the identity context: the auth
// providers an instance admin configures and, as they arrive, the sign-ins,
// identities and directory provisioning built on them.
package identity

import (
	"context"
	"errors"
	"net/url"
	"slices"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/domain/identity"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/precondition"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// ErrNotFound is what a store answers for a provider it does not hold.
var ErrNotFound = errors.New("identity: not found")

var (
	errProviderNotFound = apperrors.NotFound("not_found", "the instance has no auth provider with this slug")

	// ErrBaseURLRequired refuses configuring a provider on an instance that
	// does not know its own public address: the provider's redirect URI, which
	// the identity provider is told, is built from it.
	ErrBaseURLRequired = apperrors.Invalid("base_url_required",
		"an auth provider's URLs are built from the instance's public URL; set FLAGNETIC_BASE_URL")
)

// Transactor runs a unit of work.
type Transactor interface {
	Within(ctx context.Context, fn func(ctx context.Context) error) error
}

// AuditLog records the audit entry of a change, in the unit of work of the
// change.
type AuditLog interface {
	Record(ctx context.Context, e governance.Entry) error
}

// Sealer seals a value under the instance's secret key.
type Sealer interface {
	Seal(purpose secret.Purpose, plaintext []byte, binding secret.Binding) (string, error)
	// Rebind returns sealed bound to binding, sealing again a value sealed
	// before rows were bound.
	Rebind(purpose secret.Purpose, sealed string, binding secret.Binding) (string, error)
}

// ProviderStore keeps auth providers.
type ProviderStore interface {
	// Providers returns every provider, ordered by display name.
	Providers(ctx context.Context) ([]identity.Provider, error)
	// EnabledProviders returns the enabled providers, ordered by display name.
	EnabledProviders(ctx context.Context) ([]identity.Provider, error)
	// Provider returns the provider with slug, or ErrNotFound.
	Provider(ctx context.Context, slug string) (identity.Provider, error)
	// ProviderByID returns the provider with the identifier, or ErrNotFound.
	ProviderByID(ctx context.Context, provider identity.ProviderID) (identity.Provider, error)
	// LockProvider is Provider, locking the provider's row until the unit of
	// work ctx carries ends.
	LockProvider(ctx context.Context, slug string) (identity.Provider, error)
	// CreateProvider stores p, answering a taken slug as a conflict.
	CreateProvider(ctx context.Context, p identity.Provider) error
	// UpdateProvider stores p in place of the provider with its identifier:
	// everything an edit changes, and the sealed client secret.
	UpdateProvider(ctx context.Context, p identity.Provider) error
	// SetProviderEnabled stores p's enabled flag, the time it was enabled, its
	// update time and its version.
	SetProviderEnabled(ctx context.Context, p identity.Provider) error
	DeleteProvider(ctx context.Context, provider identity.ProviderID) error
	// HasIdentities reports whether any identity is linked through provider,
	// reading in the unit of work ctx carries.
	HasIdentities(ctx context.Context, provider identity.ProviderID) (bool, error)
	// ProviderUsage returns how much each provider that has identities is
	// used, read at once for all of them.
	ProviderUsage(ctx context.Context) (map[identity.ProviderID]ProviderUsage, error)
	// UsageOfProvider returns how much provider is used, reading in the unit
	// of work ctx carries.
	UsageOfProvider(ctx context.Context, provider identity.ProviderID) (ProviderUsage, error)
}

// ProviderUsage is how much an auth provider is used.
type ProviderUsage struct {
	// Members is how many members hold an identity at the provider.
	Members int
	// LastSignInAt is when one of those identities last signed in, nil when
	// none ever did.
	LastSignInAt *time.Time
}

// ProviderView is an auth provider as an instance admin sees it: how it is
// configured and how much it is used.
type ProviderView struct {
	identity.Provider
	Usage ProviderUsage
}

// ProviderReference is something that depends on an auth provider, such as
// the identities linked through it. Each context that holds one adds its own
// to the deletion check.
type ProviderReference interface {
	// ProviderUses names what refers to provider, such as "identities";
	// nothing when nothing does. It reads in the unit of work ctx carries.
	ProviderUses(ctx context.Context, provider identity.ProviderID) ([]string, error)
}

// ProviderDeps are what the auth provider use cases run on.
type ProviderDeps struct {
	Tx    Transactor
	Store ProviderStore
	Audit AuditLog
	Clock clock.Clock
	IDs   *id.Source
	// Sealer seals client secrets.
	Sealer Sealer
	// BaseURL is the instance's public origin, nil when not configured.
	BaseURL *url.URL
	// SAML reads the metadata of SAML identity providers and SPKeys makes the
	// key pairs the instance presents to them; both are unused until a SAML
	// provider is written.
	SAML   SAMLMetadataReader
	SPKeys SPKeyGenerator
	// References are what keeps a provider from being deleted.
	References []ProviderReference
	// Settings tell what the auth settings ask of a provider: the domains
	// enforced to it, and whether local login leaves another way in.
	Settings ProviderSettings
}

// ProviderSettings is what changing an auth provider asks of the auth
// settings, which the access context keeps.
type ProviderSettings interface {
	// LockProviderSettings locks the auth settings until the unit of work
	// ends and returns what they ask of the provider with the slug. It is
	// taken before the provider's own lock, as changing the settings takes
	// it before reading the providers they name, so neither change can
	// leave the settings sending people to a provider that let them down.
	LockProviderSettings(ctx context.Context, slug string) (SettingsOfProvider, error)
	// RevokeProviderSessions ends, at at, every session opened through the
	// provider with the slug and not ended yet, whoever holds it, and
	// returns how many it ended.
	RevokeProviderSessions(ctx context.Context, slug string, at time.Time) (int, error)
}

// SettingsOfProvider is what the auth settings ask of one auth provider.
type SettingsOfProvider struct {
	// LocalLoginEnabled is whether members may sign in with a password.
	LocalLoginEnabled bool
	// EnforcedDomains are the email domains enforced to the provider.
	EnforcedDomains []string
	// Features are the experimental features that are on.
	Features identity.FeaturesOn
}

// What a provider_in_use refusal names besides what ProviderReference does:
// the enforced domains that send people to the provider, and its being the
// only way in while local login is disabled.
const (
	usedByEnforcedDomains = "enforced domains"
	usedByOnlyWayIn       = "only way in"
)

var errIdentitiesLinked = apperrors.Conflict("provider_identities_linked",
	"members have identities linked at this provider, whose subjects the new issuer, entity ID, user-info URL or subject claim could repeat for other people: unlink them first, or create a new provider")

// movesSubjects reports whether the edit from before to after, reading meta
// as the identity provider's metadata, changes who the subjects of the
// provider's identities are: the issuer of an OIDC provider, the entity ID of
// a SAML one, where an OAuth2 one reads the subject.
func movesSubjects(before, after identity.Provider, meta *identity.IDPMetadata) bool {
	switch {
	case before.OIDC != nil && after.OIDC != nil:
		return before.OIDC.Issuer != after.OIDC.Issuer
	case before.SAML != nil && meta != nil:
		return before.SAML.IDP.EntityID != meta.EntityID
	case before.OAuth2 != nil && after.OAuth2 != nil:
		return before.OAuth2.MovesSubjects(*after.OAuth2)
	}
	return false
}

func providerInUse(detail string, uses []string) error {
	return apperrors.Conflict("provider_in_use", detail).WithExtension("used_by", uses)
}

// workingProviders returns the providers that sign people in with the
// features on on, ordered by display name.
func workingProviders(ctx context.Context, store ProviderStore, on identity.FeaturesOn) ([]identity.Provider, error) {
	enabled, err := store.EnabledProviders(ctx)
	if err != nil {
		return nil, err
	}
	return slices.DeleteFunc(enabled, func(p identity.Provider) bool { return !p.Works(on) }), nil
}

// settingsUses names what the auth settings ask of the providers taken that
// taking them away at once, by disabling or deleting one or switching off the
// feature of several, would break: the domains enforced to them, and no other
// provider working while local login is disabled. The settings, whose rules
// are for all of taken, are locked.
func settingsUses(ctx context.Context, store ProviderStore, rules SettingsOfProvider, taken ...identity.Provider) ([]string, error) {
	var uses []string
	if len(rules.EnforcedDomains) > 0 {
		uses = append(uses, usedByEnforcedDomains)
	}
	works := func(p identity.Provider) bool { return p.Works(rules.Features) }
	if rules.LocalLoginEnabled || !slices.ContainsFunc(taken, works) {
		return uses, nil
	}
	working, err := workingProviders(ctx, store, rules.Features)
	if err != nil {
		return nil, err
	}
	for _, other := range working {
		if !slices.ContainsFunc(taken, func(p identity.Provider) bool { return p.ID == other.ID }) {
			return uses, nil
		}
	}
	return append(uses, usedByOnlyWayIn), nil
}

// change runs fn, which changes a provider and returns it, in a unit of work
// and answers the provider with its usage as that unit of work sees it.
func (d ProviderDeps) change(ctx context.Context, fn func(ctx context.Context) (identity.Provider, error)) (ProviderView, error) {
	var out ProviderView
	err := d.Tx.Within(ctx, func(ctx context.Context) error {
		p, err := fn(ctx)
		if err != nil {
			return err
		}
		out.Provider = p
		out.Usage, err = d.Store.UsageOfProvider(ctx, p.ID)
		return err
	})
	if err != nil {
		return ProviderView{}, err
	}
	return out, nil
}

func (d ProviderDeps) now() time.Time { return d.Clock.Now().UTC().Truncate(time.Microsecond) }

// requireBaseURL refuses a write to a provider while the instance does not
// know its public address.
func (d ProviderDeps) requireBaseURL() error {
	if d.BaseURL == nil {
		return ErrBaseURLRequired
	}
	return nil
}

func providerOf(ctx context.Context, store ProviderStore, slug string) (identity.Provider, error) {
	p, err := store.Provider(ctx, slug)
	if errors.Is(err, ErrNotFound) {
		return p, errProviderNotFound
	}
	return p, err
}

func lockProvider(ctx context.Context, store ProviderStore, slug string) (identity.Provider, error) {
	p, err := store.LockProvider(ctx, slug)
	if errors.Is(err, ErrNotFound) {
		return p, errProviderNotFound
	}
	return p, err
}

// redacted stands for a provider's client secret in its audit values, so an
// auditor sees there is one and never reads it.
const redacted = "[redacted]"

// providerValues returns what the audit log records of p.
func providerValues(p identity.Provider) map[string]any {
	v := map[string]any{
		"id": p.ID.String(), "slug": p.Slug, "kind": string(p.Kind), "display_name": p.DisplayName, "enabled": p.Enabled,
		"domains": p.Domains, "link_by_email": p.LinkByEmail, "auto_provision": p.AutoProvision,
		"required_groups": p.RequiredGroups,
		"icon":            string(p.Icon), "complete": p.Complete(), "missing": p.Missing(),
	}
	if p.Preset != "" {
		v["preset"] = string(p.Preset)
	}
	if p.EnabledAt != nil {
		v["enabled_at"] = p.EnabledAt.UTC().Format(time.RFC3339)
	}
	if o := p.OIDC; o != nil {
		// A draft has no value for what it was not given yet.
		if o.Issuer != "" {
			v["issuer"] = o.Issuer
		}
		if o.ClientID != "" {
			v["client_id"] = o.ClientID
		}
		if o.SealedClientSecret != "" {
			v["client_secret"] = redacted
		}
		v["scopes"], v["require_verified_email"] = o.Scopes, o.RequireVerifiedEmail
		v["claims"] = map[string]any{"email": o.Claims.Email, "name": o.Claims.Name, "groups": o.Claims.Groups}
	}
	if o := p.OAuth2; o != nil {
		for field, value := range map[string]string{
			"authorization_url": o.AuthorizationURL, "token_url": o.TokenURL, "userinfo_url": o.UserInfoURL, "client_id": o.ClientID,
		} {
			if value != "" {
				v[field] = value
			}
		}
		if o.SealedClientSecret != "" {
			v["client_secret"] = redacted
		}
		v["scopes"], v["require_verified_email"] = o.Scopes, o.RequireVerifiedEmail
		v["claims"] = map[string]any{
			"subject": o.Claims.Subject, "email": o.Claims.Email, "email_verified": o.Claims.EmailVerified, "name": o.Claims.Name,
			"groups": o.Claims.Groups,
		}
	}
	if c := p.SAML; c != nil {
		v["sign_requests"], v["name_id_format"] = c.SignRequests, c.NameIDFormat
		v["claims"] = map[string]any{"email": c.Claims.Email, "name": c.Claims.Name, "groups": c.Claims.Groups}
		// The instance's own certificates are named by fingerprint: enough to
		// tell a rotation from the audit log, and no key.
		spCerts := []string{}
		for _, cert := range c.SPCertificates() {
			spCerts = append(spCerts, cert.SHA256)
		}
		v["sp_certificates"], v["rotation_pending"] = spCerts, c.RotationPending()
		if c.IDP.EntityID == "" {
			return v
		}
		v["idp_entity_id"], v["idp_sso_url"] = c.IDP.EntityID, c.IDP.SSOURL
		certs := make([]string, 0, len(c.IDP.Certificates))
		for _, info := range c.IDP.CertificateInfos() {
			certs = append(certs, info.SHA256)
		}
		v["idp_certificates"] = certs
		// The pasted document is as large as a megabyte and its content is in
		// the certificates and URL above; its audit value is that there is one.
		if c.MetadataURL != "" {
			v["idp_metadata_url"] = c.MetadataURL
		} else {
			v["idp_metadata_xml"] = "[pasted]"
		}
	}
	return v
}

// record writes the audit entry of action on a provider, made at now in req.
func (d ProviderDeps) record(ctx context.Context, now time.Time, req governance.Request, action string,
	before, after *identity.Provider,
) error {
	p := after
	if p == nil {
		p = before
	}
	r := governance.Record{Action: action, Entity: governance.Entity{Kind: "auth_provider", ID: p.ID.String(), Key: p.Slug}}
	if before != nil {
		r.Before = providerValues(*before)
	}
	if after != nil {
		r.After = providerValues(*after)
	}
	entry, err := governance.NewEntry(id.New[governance.Entry](d.IDs), now, req, r)
	if err != nil {
		return err
	}
	return d.Audit.Record(ctx, entry)
}

// ListProviders answers the instance's auth providers.
type ListProviders struct{ store ProviderStore }

// NewListProviders returns the query.
func NewListProviders(store ProviderStore) *ListProviders { return &ListProviders{store: store} }

// Handle returns every provider with its usage, ordered by display name.
func (h *ListProviders) Handle(ctx context.Context) ([]ProviderView, error) {
	list, err := h.store.Providers(ctx)
	if err != nil {
		return nil, err
	}
	usage, err := h.store.ProviderUsage(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]ProviderView, len(list))
	for i, p := range list {
		out[i] = ProviderView{Provider: p, Usage: usage[p.ID]}
	}
	return out, nil
}

// GetProvider answers one auth provider.
type GetProvider struct{ store ProviderStore }

// NewGetProvider returns the query.
func NewGetProvider(store ProviderStore) *GetProvider { return &GetProvider{store: store} }

// Handle returns the provider with slug and its usage, or not_found.
func (h *GetProvider) Handle(ctx context.Context, slug string) (ProviderView, error) {
	p, err := providerOf(ctx, h.store, slug)
	if err != nil {
		return ProviderView{}, err
	}
	usage, err := h.store.UsageOfProvider(ctx, p.ID)
	return ProviderView{Provider: p, Usage: usage}, err
}

// ListEnabledProviders answers the providers the sign-in page offers.
type ListEnabledProviders struct {
	store    ProviderStore
	features Features
}

// NewListEnabledProviders returns the query.
func NewListEnabledProviders(store ProviderStore, features Features) *ListEnabledProviders {
	return &ListEnabledProviders{store: store, features: features}
}

// Handle returns the enabled providers whose experimental feature, if they
// belong to one, is on, ordered by display name.
func (h *ListEnabledProviders) Handle(ctx context.Context) ([]identity.Provider, error) {
	on, err := h.features.FeaturesOn(ctx)
	if err != nil {
		return nil, err
	}
	return workingProviders(ctx, h.store, on)
}

// CreateProviderCommand asks for an auth provider.
type CreateProviderCommand struct {
	Input   identity.ProviderInput
	Request governance.Request
}

// CreateProvider creates an auth provider.
type CreateProvider struct{ d ProviderDeps }

// NewCreateProvider returns the handler.
func NewCreateProvider(d ProviderDeps) *CreateProvider { return &CreateProvider{d: d} }

// Handle checks the provider, seals its client secret, stores it and records
// auth_provider.created without the secret. A provider that still lacks
// something is stored as a disabled draft, unless it was asked to be enabled.
// One whose experimental feature is off is refused
// experimental_feature_disabled.
func (h *CreateProvider) Handle(ctx context.Context, cmd CreateProviderCommand) (ProviderView, error) {
	if err := h.d.requireBaseURL(); err != nil {
		return ProviderView{}, err
	}
	in, err := identity.CheckProviderInput(cmd.Input)
	if err != nil {
		return ProviderView{}, err
	}
	now := h.d.now()
	var p identity.Provider
	pid := id.New[identity.Provider](h.d.IDs)
	if in.Kind == identity.KindSAML {
		p, err = h.newSAML(ctx, pid, in, now)
	} else {
		p, err = h.newClient(pid, in, now)
	}
	if err != nil {
		return ProviderView{}, err
	}
	return h.d.change(ctx, func(ctx context.Context) (identity.Provider, error) {
		rules, txErr := h.d.Settings.LockProviderSettings(ctx, p.Slug)
		if txErr != nil {
			return p, txErr
		}
		if txErr = p.FeatureRefusal(rules.Features); txErr != nil {
			return p, txErr
		}
		if txErr = h.d.Store.CreateProvider(ctx, p); txErr != nil {
			return p, txErr
		}
		return p, h.d.record(ctx, now, cmd.Request, "auth_provider.created", nil, &p)
	})
}

// newClient returns the provider in names, of a kind the instance is a client
// of with a secret, sealed when in gives one.
func (h *CreateProvider) newClient(pid identity.ProviderID, in identity.ProviderInput, now time.Time) (identity.Provider, error) {
	sealed, given := "", in.OIDC.ClientSecret
	if in.Kind == identity.KindOAuth2 {
		given = in.OAuth2.ClientSecret
	}
	if given != nil {
		var err error
		if sealed, err = h.d.Sealer.Seal(clientSecretPurpose(in.Kind), []byte(given.Reveal()), providerSecretBinding(pid)); err != nil {
			return identity.Provider{}, err
		}
	}
	return identity.New(pid, in, sealed, now), nil
}

// newSAML returns the SAML provider in names: its identity provider's metadata
// read when it gives any, a key pair generated and its private key sealed. A
// draft has its key pair from the start: registering the instance at the
// identity provider, which comes first, can ask for the certificate.
func (h *CreateProvider) newSAML(ctx context.Context, pid identity.ProviderID, in identity.ProviderInput, now time.Time) (identity.Provider, error) {
	var meta identity.IDPMetadata
	if in.SAML.HasMetadata() {
		var metadataURL, metadataXML string
		if in.SAML.MetadataURL != nil {
			metadataURL = *in.SAML.MetadataURL
		}
		if in.SAML.MetadataXML != nil {
			metadataXML = *in.SAML.MetadataXML
		}
		var err error
		if meta, err = readIDPMetadata(ctx, h.d.SAML, metadataURL, metadataXML); err != nil {
			return identity.Provider{}, err
		}
	}
	sp, err := sealSPKey(h.d.SPKeys, h.d.Sealer, pid, now)
	if err != nil {
		return identity.Provider{}, err
	}
	return identity.NewSAML(pid, in, meta, sp, now), nil
}

// UpdateProviderCommand is an edit of the provider Slug, based on its version
// Expected.
type UpdateProviderCommand struct {
	Slug     string
	Change   identity.ProviderChange
	Expected precondition.Version
	Request  governance.Request
}

// UpdateProvider edits an auth provider.
type UpdateProvider struct{ d ProviderDeps }

// NewUpdateProvider returns the handler.
func NewUpdateProvider(d ProviderDeps) *UpdateProvider { return &UpdateProvider{d: d} }

// Handle applies the change to the provider read under its lock, sealing a
// new client secret, and records auth_provider.updated; an edit that changes
// nothing stores and records nothing. Enabling and disabling are operations
// of their own. While the provider's experimental feature is off it is refused
// experimental_feature_disabled.
func (h *UpdateProvider) Handle(ctx context.Context, cmd UpdateProviderCommand) (ProviderView, error) {
	if err := h.d.requireBaseURL(); err != nil {
		return ProviderView{}, err
	}
	if cmd.Change.ClientSecret != nil {
		if err := identity.CheckClientSecret(*cmd.Change.ClientSecret); err != nil {
			return ProviderView{}, err
		}
	}
	// New metadata is read before the unit of work: a fetch must not hold the
	// provider's row.
	var meta *identity.IDPMetadata
	if cmd.Change.MetadataChanged() {
		current, err := providerOf(ctx, h.d.Store, cmd.Slug)
		if err != nil {
			return ProviderView{}, err
		}
		checked, err := current.CheckChange(cmd.Change)
		if err != nil {
			return ProviderView{}, err
		}
		read, err := readIDPMetadata(ctx, h.d.SAML, checked.SAML.MetadataURL, checked.SAML.MetadataXML)
		if err != nil {
			return ProviderView{}, err
		}
		meta = &read
	}
	now := h.d.now()
	return h.d.change(ctx, func(ctx context.Context) (identity.Provider, error) {
		rules, err := h.d.Settings.LockProviderSettings(ctx, cmd.Slug)
		if err != nil {
			return identity.Provider{}, err
		}
		before, err := lockProvider(ctx, h.d.Store, cmd.Slug)
		if err != nil {
			return before, err
		}
		if err = before.FeatureRefusal(rules.Features); err != nil {
			return before, err
		}
		if err = precondition.Check(cmd.Expected, before.Version); err != nil {
			return before, err
		}
		// Sealed once the provider is locked: the secret is bound to its row.
		var sealed string
		if cmd.Change.ClientSecret != nil {
			if sealed, err = h.d.Sealer.Seal(clientSecretPurpose(before.Kind), []byte(cmd.Change.ClientSecret.Reveal()),
				providerSecretBinding(before.ID)); err != nil {
				return before, err
			}
		}
		after, err := before.CheckChange(cmd.Change)
		if err != nil {
			return before, err
		}
		for _, d := range rules.EnforcedDomains {
			if !after.VouchesForDomain(d) {
				return before, providerInUse("an enforced domain names this provider, which would no longer vouch for it; lift the enforcement first",
					[]string{usedByEnforcedDomains})
			}
		}
		if movesSubjects(before, after, meta) {
			// An identity is its subject at the provider, which names a person
			// only within one issuer or entity: a subject of the new one equal to
			// a linked subject would sign in as the member who linked it.
			linked, linkedErr := h.d.Store.HasIdentities(ctx, before.ID)
			if linkedErr != nil {
				return before, linkedErr
			}
			if linked {
				return before, errIdentitiesLinked
			}
		}
		if meta != nil && after.SAML != nil {
			after = after.WithIDPMetadata(*meta, now)
		}
		if sealed == "" && meta == nil && after.Same(before) {
			return before, nil
		}
		if sealed != "" {
			after = after.WithSealedClientSecret(sealed)
		}
		if after, err = rebindProvider(h.d.Sealer, after); err != nil {
			return before, err
		}
		after.UpdatedAt, after.Version = now, before.Version+1
		if err = h.d.Store.UpdateProvider(ctx, after); err != nil {
			return before, err
		}
		return after, h.d.record(ctx, now, cmd.Request, "auth_provider.updated", &before, &after)
	})
}

// ProviderCommand names the provider Slug, acted on in Request.
type ProviderCommand struct {
	Slug    string
	Request governance.Request
}

// EnableProvider enables an auth provider.
type EnableProvider struct{ d ProviderDeps }

// NewEnableProvider returns the handler.
func NewEnableProvider(d ProviderDeps) *EnableProvider { return &EnableProvider{d: d} }

// Handle enables the provider and records auth_provider.enabled; an enabled
// provider is returned as it is and nothing is recorded. One that lacks
// something is refused provider_incomplete, and one whose experimental feature
// is off experimental_feature_disabled, enabled already or not.
func (h *EnableProvider) Handle(ctx context.Context, cmd ProviderCommand) (ProviderView, error) {
	if err := h.d.requireBaseURL(); err != nil {
		return ProviderView{}, err
	}
	return setEnabled(ctx, h.d, cmd, true)
}

// DisableProvider disables an auth provider.
type DisableProvider struct{ d ProviderDeps }

// NewDisableProvider returns the handler.
func NewDisableProvider(d ProviderDeps) *DisableProvider { return &DisableProvider{d: d} }

// Handle disables the provider, which stops its sign-ins, ends the sessions
// it opened and leaves its members, identities and grants as they are, and records
// auth_provider.disabled; a disabled provider is returned as it is and
// nothing is recorded. A provider an enforced domain names, or the only
// enabled one while local login is disabled, is refused provider_in_use:
// nobody could sign in where the settings send them.
func (h *DisableProvider) Handle(ctx context.Context, cmd ProviderCommand) (ProviderView, error) {
	return setEnabled(ctx, h.d, cmd, false)
}

func setEnabled(ctx context.Context, d ProviderDeps, cmd ProviderCommand, enabled bool) (ProviderView, error) {
	now := d.now()
	return d.change(ctx, func(ctx context.Context) (identity.Provider, error) {
		rules, err := d.Settings.LockProviderSettings(ctx, cmd.Slug)
		if err != nil {
			return identity.Provider{}, err
		}
		before, err := lockProvider(ctx, d.Store, cmd.Slug)
		if err != nil {
			return before, err
		}
		if enabled {
			if err = before.FeatureRefusal(rules.Features); err != nil {
				return before, err
			}
		} else {
			uses, usesErr := settingsUses(ctx, d.Store, rules, before)
			if usesErr != nil {
				return before, usesErr
			}
			if len(uses) > 0 {
				return before, providerInUse("people are sent to this provider: lift the enforcement of its domains, or enable local login or another provider, first", uses)
			}
		}
		after, changed := before.Disable(now)
		action := "auth_provider.disabled"
		if enabled {
			if after, changed, err = before.Enable(now); err != nil {
				return before, err
			}
			action = "auth_provider.enabled"
		}
		if !changed {
			return before, nil
		}
		if err = d.Store.SetProviderEnabled(ctx, after); err != nil {
			return before, err
		}
		if !enabled {
			// A session the provider opened would otherwise outlive the
			// switch that stops its sign-ins.
			if _, err = d.Settings.RevokeProviderSessions(ctx, cmd.Slug, now); err != nil {
				return before, err
			}
		}
		return after, d.record(ctx, now, cmd.Request, action, &before, &after)
	})
}

// DeleteProvider deletes an auth provider.
type DeleteProvider struct{ d ProviderDeps }

// NewDeleteProvider returns the handler.
func NewDeleteProvider(d ProviderDeps) *DeleteProvider { return &DeleteProvider{d: d} }

// Handle deletes the provider and records auth_provider.deleted, unless
// something refers to it: then it is refused provider_in_use, naming what
// does in used_by, such as an enforced domain or its being the only enabled
// provider while local login is disabled. A provider in use is disabled
// instead, where the auth settings allow it.
func (h *DeleteProvider) Handle(ctx context.Context, cmd ProviderCommand) error {
	now := h.d.now()
	return h.d.Tx.Within(ctx, func(ctx context.Context) error {
		rules, err := h.d.Settings.LockProviderSettings(ctx, cmd.Slug)
		if err != nil {
			return err
		}
		before, err := lockProvider(ctx, h.d.Store, cmd.Slug)
		if err != nil {
			return err
		}
		uses, err := settingsUses(ctx, h.d.Store, rules, before)
		if err != nil {
			return err
		}
		for _, ref := range h.d.References {
			u, usesErr := ref.ProviderUses(ctx, before.ID)
			if usesErr != nil {
				return usesErr
			}
			uses = append(uses, u...)
		}
		if len(uses) > 0 {
			return apperrors.Conflict("provider_in_use",
				"something depends on the auth provider; disable it instead of deleting it").WithExtension("used_by", uses)
		}
		if err = h.d.Store.DeleteProvider(ctx, before.ID); err != nil {
			return err
		}
		return h.d.record(ctx, now, cmd.Request, "auth_provider.deleted", &before, nil)
	})
}
