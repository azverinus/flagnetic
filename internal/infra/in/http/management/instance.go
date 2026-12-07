package management

import (
	"context"
	"math"
	"time"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	"github.com/azverinus/flagnetic/internal/domain/access"
)

// GetAuthSettings answers the instance's auth settings.
func (a *api) GetAuthSettings(ctx context.Context, _ GetAuthSettingsRequestObject) (GetAuthSettingsResponseObject, error) {
	s, err := a.h.GetAuthSettings.Handle(ctx)
	if err != nil {
		return nil, err
	}
	return GetAuthSettings200JSONResponse(authSettingsOf(s)), nil
}

// UpdateAuthSettings replaces the instance's auth settings.
func (a *api) UpdateAuthSettings(ctx context.Context, req UpdateAuthSettingsRequestObject) (UpdateAuthSettingsResponseObject, error) {
	b := req.Body
	passkeyRequired := access.PasskeyRequiredOff
	if b.PasskeyRequired != nil {
		passkeyRequired = access.PasskeyRequirement(*b.PasskeyRequired)
	}
	s, err := a.h.UpdateAuthSettings.Handle(ctx, appaccess.UpdateAuthSettingsCommand{
		KeepPasskeySignIn: b.PasskeySignInEnabled == nil, KeepPasskeyRequired: b.PasskeyRequired == nil,
		Settings: access.AuthSettings{
			SessionIdleTimeout:       seconds(b.SessionIdleTimeoutSeconds),
			SessionAbsoluteTimeout:   seconds(b.SessionAbsoluteTimeoutSeconds),
			TokenMaxLifetime:         seconds(b.TokenMaxLifetimeSeconds),
			TokenExpiryRequired:      b.TokenExpiryRequired,
			PasswordMinLength:        b.PasswordMinLength,
			SelfServicePasswordReset: b.SelfServicePasswordReset,
			LocalLoginEnabled:        b.LocalLoginEnabled,
			PasskeySignInEnabled:     b.PasskeySignInEnabled != nil && *b.PasskeySignInEnabled,
			PasskeyRequired:          passkeyRequired,
			SSOEnforcedDomains: each(b.SsoEnforcedDomains, func(d SsoEnforcedDomain) access.EnforcedDomain {
				return access.EnforcedDomain{Domain: d.Domain, Provider: d.Provider}
			}),
		},
		Caller: callerOf(ctx), Request: requestOf(ctx),
	})
	if err != nil {
		return nil, err
	}
	return UpdateAuthSettings200JSONResponse(authSettingsOf(s)), nil
}

// ListExperimentalFeatures answers every experimental feature.
func (a *api) ListExperimentalFeatures(ctx context.Context, _ ListExperimentalFeaturesRequestObject) (ListExperimentalFeaturesResponseObject, error) {
	features, err := a.h.ListExperimentalFeatures.Handle(ctx)
	if err != nil {
		return nil, err
	}
	return ListExperimentalFeatures200JSONResponse{Items: each(features, experimentalFeatureOf)}, nil
}

// SwitchExperimentalFeature switches an experimental feature on or off.
func (a *api) SwitchExperimentalFeature(ctx context.Context, req SwitchExperimentalFeatureRequestObject) (SwitchExperimentalFeatureResponseObject, error) {
	f, err := a.h.SwitchExperimentalFeature.Handle(ctx, appaccess.SwitchExperimentalFeatureCommand{
		Feature: req.Feature, Enabled: req.Body.Enabled, Caller: callerOf(ctx), Request: requestOf(ctx),
	})
	if err != nil {
		return nil, err
	}
	return SwitchExperimentalFeature200JSONResponse(experimentalFeatureOf(f)), nil
}

func experimentalFeatureOf(f appaccess.FeatureStatus) ExperimentalFeature {
	return ExperimentalFeature{
		Feature: ExperimentalFeatureName(f.Feature), Enabled: f.Enabled,
		Members: f.Members, MembersWithoutOtherWayIn: f.WithoutOtherWayIn,
	}
}

// seconds returns n seconds as a duration, saturated at the bounds a
// duration holds, so a number too large to be one stays out of range rather
// than wrapping into it.
func seconds(n int64) time.Duration {
	const limit = math.MaxInt64 / int64(time.Second)
	switch {
	case n > limit:
		return math.MaxInt64
	case n < -limit:
		return math.MinInt64
	}
	return time.Duration(n) * time.Second
}

func authSettingsOf(s access.AuthSettings) AuthSettings {
	passkeyRequired := PasskeyRequirement(s.PasskeyRequired)
	return AuthSettings{
		SessionIdleTimeoutSeconds:     int64(s.SessionIdleTimeout / time.Second),
		SessionAbsoluteTimeoutSeconds: int64(s.SessionAbsoluteTimeout / time.Second),
		TokenMaxLifetimeSeconds:       int64(s.TokenMaxLifetime / time.Second),
		TokenExpiryRequired:           s.TokenExpiryRequired,
		PasswordMinLength:             s.PasswordMinLength,
		SelfServicePasswordReset:      s.SelfServicePasswordReset,
		LocalLoginEnabled:             s.LocalLoginEnabled,
		PasskeySignInEnabled:          &s.PasskeySignInEnabled,
		PasskeyRequired:               &passkeyRequired,
		SsoEnforcedDomains: each(s.SSOEnforcedDomains, func(d access.EnforcedDomain) SsoEnforcedDomain {
			return SsoEnforcedDomain{Domain: d.Domain, Provider: d.Provider}
		}),
	}
}
