package access

import (
	"context"
	"slices"
	"strconv"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// AuthSettingsReader reads the auth settings in force.
type AuthSettingsReader interface {
	AuthSettings(ctx context.Context) (access.AuthSettings, error)
}

// AuthSettingsSharer reads the auth settings as stored, for a unit of work
// that opens a session or changes what the settings decide about.
type AuthSettingsSharer interface {
	// ShareAuthSettings returns the settings and holds them against a change
	// until the unit of work ends. A change locks them first and ends the
	// sessions the new settings refuse once it holds the lock, so a session
	// opened under the old settings either commits before it and is seen by
	// that sweep, or begins after it and is judged by the new settings.
	ShareAuthSettings(ctx context.Context) (access.AuthSettings, error)
}

// AuthSettingsStore keeps the auth settings.
type AuthSettingsStore interface {
	// LockAuthSettings returns the settings and locks them until the
	// transaction ends.
	LockAuthSettings(ctx context.Context) (access.AuthSettings, error)
	// SaveAuthSettings stores the settings and announces the change to
	// every replica once the transaction commits.
	SaveAuthSettings(ctx context.Context, s access.AuthSettings) error
	// RevokeRefusedSessions ends, at at, every session not ended yet that
	// the settings s no longer let sign its member in (see
	// AuthSettings.SessionRefusal), and returns how many it ended.
	RevokeRefusedSessions(ctx context.Context, s access.AuthSettings, at time.Time) (int, error)
}

// AuthSettingsCache is a replica's copy of the settings.
type AuthSettingsCache interface {
	// Forget drops the copy, so the replica's next read sees a change it
	// just made.
	Forget()
}

// GetAuthSettings answers the auth settings in force.
type GetAuthSettings struct{ settings AuthSettingsReader }

// NewGetAuthSettings returns the query.
func NewGetAuthSettings(settings AuthSettingsReader) *GetAuthSettings {
	return &GetAuthSettings{settings: settings}
}

// Handle returns the settings.
func (h *GetAuthSettings) Handle(ctx context.Context) (access.AuthSettings, error) {
	return h.settings.AuthSettings(ctx)
}

// EnforcementProvider is an auth provider as enforcing a domain to it asks:
// whether it is enabled and vouches for the domain.
type EnforcementProvider struct {
	// Enabled is false also while the provider's experimental feature is off.
	Enabled bool
	// Vouches is whether the domain is one of the provider's, named by itself
	// or covered by a mask.
	Vouches bool
}

// EnforcementProviders is what the access context asks of the identity
// context about the auth providers enforced domains name.
type EnforcementProviders interface {
	// EnforcementProvider returns the provider with the slug as enforcing
	// domain to it asks, judged with the experimental features on on; false
	// when none has the slug.
	EnforcementProvider(ctx context.Context, slug, domain string, on access.FeaturesOn) (EnforcementProvider, bool, error)
}

// UpdateAuthSettings replaces the auth settings.
type UpdateAuthSettings struct {
	d UpdateAuthSettingsDeps
}

// UpdateAuthSettingsDeps are what replacing the auth settings works with.
type UpdateAuthSettingsDeps struct {
	Tx    Transactor
	Store AuthSettingsStore
	Cache AuthSettingsCache
	// Providers tell whether an enforced domain's provider may have it.
	Providers EnforcementProviders
	// Ways tell whether the caller can still sign in under the new settings,
	// as disabling local login asks.
	Ways  *WaysIn
	Audit AuditLog
	Clock clock.Clock
	IDs   *id.Source
}

// NewUpdateAuthSettings returns the handler.
func NewUpdateAuthSettings(d UpdateAuthSettingsDeps) *UpdateAuthSettings {
	return &UpdateAuthSettings{d: d}
}

// UpdateAuthSettingsCommand replaces the settings with Settings, on behalf
// of Caller.
type UpdateAuthSettingsCommand struct {
	Settings access.AuthSettings
	// KeepPasskeySignIn leaves passkey sign-in as it is stored, whatever
	// Settings say: a client written before the setting does not name it.
	KeepPasskeySignIn bool
	// KeepPasskeyRequired leaves the requirement of a passkey as it is stored,
	// for the same reason.
	KeepPasskeyRequired bool
	Caller              access.Caller
	Request             governance.Request
}

// Handle checks the settings, stores them and records auth_settings.updated
// with the settings before and after; settings equal to those in force
// change nothing and record nothing. Each enforced domain must name an
// enabled auth provider that vouches for it (invalid_auth_settings
// otherwise). Disabling local login is refused identity_required unless the
// caller holds an identity or a passkey that the new settings still let sign
// them in, so the instance admin who closes the door keeps a way through it.
// Changing of whom a passkey is required is refused
// experimental_feature_disabled while passkeys are switched off, base_url_required while
// the instance can have none, and access.ErrPasskeyRequiredForCaller when it
// would be required of the caller, who holds none; sessions already open stay.
// Closing local login or passkey sign-in, or enforcing a domain, ends the
// sessions the new settings would not let sign in, the caller's
// own included, and records how many in sessions_revoked; personal access
// tokens are not sign-ins and stay. Every replica applies a change
// once the notification reaches it; this one at once.
func (h *UpdateAuthSettings) Handle(ctx context.Context, cmd UpdateAuthSettingsCommand) (access.AuthSettings, error) {
	s := cmd.Settings.Normalized()
	if err := s.Check(); err != nil {
		return access.AuthSettings{}, err
	}
	changed := false
	err := h.d.Tx.Within(ctx, func(ctx context.Context) error {
		// The settings are locked before any provider is read: disabling or
		// deleting a provider takes the same lock first, so neither can
		// slip in between the check and the commit.
		before, err := h.d.Store.LockAuthSettings(ctx)
		if err != nil {
			return err
		}
		// The features are switched on their own.
		s.Features = before.Features
		if cmd.KeepPasskeySignIn {
			s.PasskeySignInEnabled = before.PasskeySignInEnabled
		}
		if cmd.KeepPasskeyRequired {
			s.PasskeyRequired = before.PasskeyRequired
		}
		if before.Equal(s) {
			return nil
		}
		if err = h.checkProviders(ctx, s); err != nil {
			return err
		}
		// Whoever closes local login, or closes passkey sign-in or moves
		// enforced domains while local login is closed, must keep a way
		// through what they set: otherwise they lock themselves out. A change to anything else is not judged by
		// the caller's ways in, so an instance admin who signs in with an
		// API token can still edit the timeouts.
		if !s.LocalLoginEnabled && tightens(before, s) {
			if err = h.requireWayIn(ctx, cmd.Caller, s); err != nil {
				return err
			}
		}
		// Judged only when it changes, as the ways in are: an instance admin
		// who signs in through a provider can still edit the timeouts.
		if s.PasskeyRequired != before.PasskeyRequired {
			if err = h.checkPasskeyRequired(ctx, cmd.Caller, s); err != nil {
				return err
			}
		}
		changed = true
		now := h.d.Clock.Now()
		if err = h.d.Store.SaveAuthSettings(ctx, s); err != nil {
			return err
		}
		after := authSettingsRecord(s)
		if tightens(before, s) {
			revoked, revokeErr := h.d.Store.RevokeRefusedSessions(ctx, s, now)
			if revokeErr != nil {
				return revokeErr
			}
			if revoked > 0 {
				after["sessions_revoked"] = revoked
			}
		}
		entry, err := governance.NewEntry(id.New[governance.Entry](h.d.IDs), now, cmd.Request, governance.Record{
			Action: "auth_settings.updated",
			Entity: authSettingsEntity,
			Before: authSettingsRecord(before),
			After:  after,
		})
		if err != nil {
			return err
		}
		return h.d.Audit.Record(ctx, entry)
	})
	if err != nil {
		return access.AuthSettings{}, err
	}
	if changed {
		h.d.Cache.Forget()
	}
	return s, nil
}

var authSettingsEntity = governance.Entity{Kind: "auth_settings", ID: "instance", Key: "instance"}

// checkProviders refuses, invalid_auth_settings naming each, an enforced
// domain of s whose provider is unknown or disabled, or does not vouch for it.
func (h *UpdateAuthSettings) checkProviders(ctx context.Context, s access.AuthSettings) error {
	var vs []apperrors.Violation
	for i, d := range s.SSOEnforcedDomains {
		at := "/sso_enforced_domains/" + strconv.Itoa(i)
		p, found, err := h.d.Providers.EnforcementProvider(ctx, d.Provider, d.Domain, s.Features)
		switch {
		case err != nil:
			return err
		case !found:
			vs = append(vs, apperrors.Violation{Pointer: at + "/provider", Code: "unknown_provider", Detail: "no auth provider has this slug"})
		case !p.Enabled:
			vs = append(vs, apperrors.Violation{Pointer: at + "/provider", Code: "provider_disabled",
				Detail: "the auth provider is disabled, or its experimental feature is off; enable it first"})
		case !p.Vouches:
			vs = append(vs, apperrors.Violation{Pointer: at + "/domain", Code: "not_provider_domain",
				Detail: "the auth provider does not vouch for this domain; add it to the provider's domains first"})
		}
	}
	if len(vs) > 0 {
		return apperrors.Invalid("invalid_auth_settings", "the auth settings are not valid", vs...)
	}
	return nil
}

// requireWayIn refuses identity_required a caller who could not sign in under
// the settings s, which disable local login: they hold neither a passkey s
// accepts nor an identity at an enabled auth provider and, when s enforces the
// caller's email domain, at the provider it is enforced to. An identity at
// another provider would be refused them the moment s is in force.
func (h *UpdateAuthSettings) requireWayIn(ctx context.Context, caller access.Caller, s access.AuthSettings) error {
	kept, err := h.d.Ways.keptUnder(ctx, caller, s)
	if err == nil && !kept {
		return access.ErrIdentityRequired
	}
	return err
}

// errBaseURLRequiredForPasskeys refuses requiring passkeys of an instance that
// can have none: nobody could register the one they owe.
var errBaseURLRequiredForPasskeys = apperrors.Invalid("base_url_required",
	"FLAGNETIC_BASE_URL must be set to an address with a domain name before a passkey is required: passkeys are bound to it")

// checkPasskeyRequired refuses the requirement of s while passkeys are switched
// off, when it asks nobody and who it would lock out cannot be told, one nobody
// could meet, and one that covers caller while they hold no passkey.
func (h *UpdateAuthSettings) checkPasskeyRequired(ctx context.Context, caller access.Caller, s access.AuthSettings) error {
	if err := s.Features.Refusal(access.FeaturePasskeys); err != nil {
		return err
	}
	r := s.PasskeyRequired
	if r == access.PasskeyRequiredOff {
		return nil
	}
	if err := h.d.Ways.passkeys.Available(); err != nil {
		return errBaseURLRequiredForPasskeys.WithCause(err)
	}
	if caller.Member == nil {
		return access.ErrPasskeyRequiredForCaller
	}
	if !r.Covers(*caller.Member) {
		return nil
	}
	held, err := h.d.Ways.store.Passkeys(ctx, caller.Member.ID)
	if err != nil {
		return err
	}
	if len(held) == 0 {
		return access.ErrPasskeyRequiredForCaller
	}
	return nil
}

// tightens reports whether after closes a way in before left open: local
// login or passkey sign-in switched off, or the enforced domains changed.
func tightens(before, after access.AuthSettings) bool {
	return (before.LocalLoginEnabled && !after.LocalLoginEnabled) || (before.PasskeySignInEnabled && !after.PasskeySignInEnabled) ||
		!slices.Equal(before.SSOEnforcedDomains, after.SSOEnforcedDomains)
}

// authSettingsRecord is s as audit entries show it, in the API's terms.
func authSettingsRecord(s access.AuthSettings) map[string]any {
	return map[string]any{
		"session_idle_timeout_seconds":     int64(s.SessionIdleTimeout / time.Second),
		"session_absolute_timeout_seconds": int64(s.SessionAbsoluteTimeout / time.Second),
		"token_max_lifetime_seconds":       int64(s.TokenMaxLifetime / time.Second),
		"token_expiry_required":            s.TokenExpiryRequired,
		"password_min_length":              s.PasswordMinLength,
		"self_service_password_reset":      s.SelfServicePasswordReset,
		"local_login_enabled":              s.LocalLoginEnabled,
		"passkey_sign_in_enabled":          s.PasskeySignInEnabled,
		"passkey_required":                 s.PasskeyRequired,
		"sso_enforced_domains":             enforcedDomainsRecord(s.SSOEnforcedDomains),
	}
}

func enforcedDomainsRecord(domains []access.EnforcedDomain) []map[string]any {
	out := make([]map[string]any, 0, len(domains))
	for _, d := range domains {
		out = append(out, map[string]any{"domain": d.Domain, "provider": d.Provider})
	}
	return out
}
