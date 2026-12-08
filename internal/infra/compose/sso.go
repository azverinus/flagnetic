package compose

import (
	"context"
	"errors"
	"time"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	appidentity "github.com/azverinus/flagnetic/internal/app/identity"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/domain/identity"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	pgidentity "github.com/azverinus/flagnetic/internal/infra/out/postgres/identity"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// signInMethodOf is the method of a session opened through a provider of
// kind. Each kind is named here, so one renamed in the identity context
// stops this build's tests instead of writing a method the access context
// does not know.
func signInMethodOf(kind identity.Kind) access.SignInMethod {
	switch kind {
	case identity.KindOIDC:
		return access.SignInOIDC
	case identity.KindSAML:
		return access.SignInSAML
	case identity.KindOAuth2:
		return access.SignInOAuth2
	}
	panic("compose: no sign-in method for the auth provider kind " + string(kind)) // kinds are checked when a provider is stored
}

// ssoMembers lets the identity context reach the members of the access
// context: the two share no types, so this is where one's are turned into
// the other's.
type ssoMembers struct {
	sso     *appaccess.SSO
	ways    *appaccess.WaysIn
	creator *appaccess.CreatorAccess
}

var _ appidentity.Members = ssoMembers{}

func recordOf(m access.Member) appidentity.MemberRecord {
	return appidentity.MemberRecord{
		KnownMember: identity.KnownMember{ID: id.FromBytes[identity.Member](m.ID.Bytes()), Status: identity.MemberStatus(m.Status)},
		Email:       m.Email, DisplayName: m.DisplayName, Provider: m.Provider, CreatorSetPassword: m.CreatorSetPassword,
	}
}

// memberOf is the access member a record stands for, as far as signing in
// and its audit entries read them.
func memberOf(r appidentity.MemberRecord) access.Member {
	return access.Member{
		ID: id.FromBytes[access.Member](r.ID.Bytes()), Email: r.Email, DisplayName: r.DisplayName, Status: access.MemberStatus(r.Status),
	}
}

func (a ssoMembers) MemberByEmail(ctx context.Context, email string) (appidentity.MemberRecord, bool, error) {
	m, ok, err := a.sso.MemberByEmail(ctx, email)
	return recordOf(m), ok, err
}

func (a ssoMembers) MemberByID(ctx context.Context, member identity.MemberID) (appidentity.MemberRecord, bool, error) {
	m, ok, err := a.sso.MemberByID(ctx, id.FromBytes[access.Member](member.Bytes()))
	return recordOf(m), ok, err
}

func (a ssoMembers) MemberByExternalID(ctx context.Context, provider, externalID string) (appidentity.MemberRecord, bool, error) {
	m, ok, err := a.sso.MemberByExternalID(ctx, provider, externalID)
	return recordOf(m), ok, err
}

func (a ssoMembers) ProvisionMember(ctx context.Context, email, displayName string, kind identity.Kind, provider, requestID string) (appidentity.MemberRecord, error) {
	m, err := a.sso.ProvisionMember(ctx, email, displayName, signInMethodOf(kind), provider, requestID)
	return recordOf(m), err
}

func (a ssoMembers) PreviewMember(_ context.Context, email, displayName string) (appidentity.MemberRecord, error) {
	m, err := a.sso.PreviewMember(email, displayName)
	return recordOf(m), err
}

func (a ssoMembers) ActivateInvited(ctx context.Context, member identity.MemberID, kind identity.Kind, provider, requestID string) (appidentity.MemberRecord, error) {
	m, err := a.sso.ActivateInvited(ctx, appaccess.SSOActivation{
		Member: id.FromBytes[access.Member](member.Bytes()), Method: signInMethodOf(kind), Provider: provider, RequestID: requestID,
	})
	if errors.Is(err, appaccess.ErrNotInvited) {
		return appidentity.MemberRecord{}, identity.ErrMemberNotFound
	}
	return recordOf(m), err
}

func (a ssoMembers) HoldAuthSettings(ctx context.Context) (identity.FeaturesOn, error) {
	on, err := a.sso.HoldAuthSettings(ctx)
	return featuresOf(on), err
}

// featuresOf returns the experimental features on as the identity context
// names them. The two contexts call a feature the same; passkeys, which no
// auth provider belongs to, mean nothing there.
func featuresOf(on access.FeaturesOn) identity.FeaturesOn {
	out := make(identity.FeaturesOn, len(on))
	for i, f := range on {
		out[i] = identity.Feature(f)
	}
	return out
}

// features tells the identity context which experimental features are on, from
// the replica's copy of the auth settings.
type features struct{ settings appaccess.AuthSettingsReader }

var _ appidentity.Features = features{}

func (f features) FeaturesOn(ctx context.Context) (identity.FeaturesOn, error) {
	s, err := f.settings.AuthSettings(ctx)
	return featuresOf(s.Features), err
}

// featureProviders lets the access context ask about the auth providers that
// belong to an experimental feature, which the identity context keeps.
type featureProviders struct{ svc *appidentity.FeatureProviders }

var _ appaccess.FeatureProviders = featureProviders{}

func (p featureProviders) ProvidersOf(ctx context.Context, f access.ExperimentalFeature) ([]string, error) {
	return p.svc.Slugs(ctx, identity.Feature(f))
}

func (p featureProviders) MembersAt(ctx context.Context, f access.ExperimentalFeature) ([]access.MemberID, error) {
	held, err := p.svc.Members(ctx, identity.Feature(f))
	out := make([]access.MemberID, len(held))
	for i, m := range held {
		out[i] = id.FromBytes[access.Member](m.Bytes())
	}
	return out, err
}

func (p featureProviders) CheckSwitchOff(ctx context.Context, f access.ExperimentalFeature, s access.AuthSettings) error {
	return p.svc.CheckSwitchOff(ctx, identity.Feature(f), func(slug string) appidentity.SettingsOfProvider { return settingsOf(s, slug) })
}

func (a ssoMembers) OpenSession(ctx context.Context, s appidentity.SessionRequest) (secret.String, error) {
	cookie, err := a.sso.OpenSession(ctx, appaccess.SSOSignIn{
		Member: memberOf(s.Member), Method: signInMethodOf(s.Kind), Provider: s.Provider, ClientIP: s.ClientIP, UserAgent: s.UserAgent, RequestID: s.RequestID,
	})
	// A domain enforced to another provider while the sign-in was under way
	// is refused as one enforced when it began.
	return cookie, requireSSO(err)
}

func (a ssoMembers) Reauthenticate(ctx context.Context, r appidentity.Reauthentication) error {
	return requireSSO(a.sso.Reauthenticate(ctx, appaccess.SSOReauthentication{
		Member: memberOf(r.Member), Session: id.FromBytes[access.Session](r.Session.Bytes()),
		Method: signInMethodOf(r.Kind), Provider: r.Provider, RequestID: r.RequestID,
	}))
}

// requireSSO turns the access context's sso_required into the identity
// context's, naming the same provider; any other err is returned as it is.
func requireSSO(err error) error {
	if e, ok := apperrors.From(err); ok && e.Code == "sso_required" {
		if provider, _ := e.Extensions["provider"].(string); provider != "" {
			return appidentity.RequireSSO(provider)
		}
	}
	return err
}

func (a ssoMembers) LockInstanceAdmins(ctx context.Context) error {
	return a.sso.LockInstanceAdmins(ctx)
}

func (a ssoMembers) EndCreatorAccess(ctx context.Context, member identity.MemberID, keep identity.ID, provider, requestID string) error {
	in := appaccess.SSOTakeover{Member: memberID(member), Provider: provider, RequestID: requestID}
	if !keep.IsZero() {
		in.Identity = keep.String()
	}
	return a.creator.EndForSSO(ctx, in)
}

// identityUnlinker lets the access context unlink every identity of a member,
// which the identity context keeps.
type identityUnlinker struct{ svc *appidentity.UnlinkAll }

var _ appaccess.IdentityUnlinker = identityUnlinker{}

func (u identityUnlinker) HoldProviders(ctx context.Context, member access.MemberID) error {
	return u.svc.HoldProviders(ctx, id.FromBytes[identity.Member](member.Bytes()))
}

func (u identityUnlinker) UnlinkAll(ctx context.Context, member access.Member, keep string, req governance.Request) (int, error) {
	var kept identity.ID
	if keep != "" {
		var err error
		if kept, err = id.Parse[identity.Identity](keep); err != nil {
			return 0, err
		}
	}
	return u.svc.Handle(ctx, id.FromBytes[identity.Member](member.ID.Bytes()), member.Email, kept, req)
}

func (a ssoMembers) RevokeProviderSessions(ctx context.Context, member identity.MemberID, provider string) (int, error) {
	return a.sso.RevokeProviderSessions(ctx, id.FromBytes[access.Member](member.Bytes()), provider)
}

func (a ssoMembers) RecordFailedSignIn(ctx context.Context, member appidentity.MemberRecord, kind identity.Kind, provider, reason, requestID string) error {
	return a.sso.RecordFailedSignIn(ctx, memberOf(member), signInMethodOf(kind), provider, reason, requestID)
}

func (a ssoMembers) LockMember(ctx context.Context, member identity.MemberID) (appidentity.MemberRecord, bool, error) {
	m, err := a.ways.Lock(ctx, id.FromBytes[access.Member](member.Bytes()))
	if errors.Is(err, appaccess.ErrNotFound) {
		return appidentity.MemberRecord{}, false, nil
	}
	return recordOf(m), err == nil, err
}

func (a ssoMembers) PasswordSetAt(ctx context.Context, member identity.MemberID) (*time.Time, error) {
	return a.ways.PasswordSetAt(ctx, id.FromBytes[access.Member](member.Bytes()))
}

func (a ssoMembers) EnforcedProvider(ctx context.Context, email string) (string, error) {
	return a.sso.EnforcedProvider(ctx, email)
}

func (a ssoMembers) EnsureWayIn(ctx context.Context, member appidentity.MemberRecord, without identity.ID) error {
	return a.ways.EnsureWayIn(ctx, memberOf(member), false, without.String())
}

// identityDirectory lets the access context read the identities members
// hold, which the identity context keeps.
type identityDirectory struct{ store *pgidentity.Store }

var (
	_ appaccess.IdentityDirectory   = identityDirectory{}
	_ appaccess.IdentitiesOfMembers = identityDirectory{}
)

func (d identityDirectory) MemberIdentities(ctx context.Context, member access.MemberID, on access.FeaturesOn) ([]access.IdentityMethod, error) {
	held, err := d.store.MemberIdentities(ctx, id.FromBytes[identity.Member](member.Bytes()))
	if err != nil {
		return nil, err
	}
	out := make([]access.IdentityMethod, 0, len(held))
	for _, i := range held {
		out = append(out, identityMethodOf(i, on))
	}
	return out, nil
}

func (d identityDirectory) IdentitiesOf(ctx context.Context, members []access.MemberID, on access.FeaturesOn) (map[access.MemberID][]access.IdentityMethod, error) {
	asked := make([]identity.MemberID, len(members))
	for i, m := range members {
		asked[i] = id.FromBytes[identity.Member](m.Bytes())
	}
	held, err := d.store.IdentitiesOf(ctx, asked)
	if err != nil {
		return nil, err
	}
	out := make(map[access.MemberID][]access.IdentityMethod, len(members))
	for _, i := range held {
		holder := id.FromBytes[access.Member](i.Member.Bytes())
		out[holder] = append(out[holder], identityMethodOf(i, on))
	}
	return out, nil
}

// identityMethodOf returns i as far as it is a way in with the features on on.
func identityMethodOf(i appidentity.LinkedIdentity, on access.FeaturesOn) access.IdentityMethod {
	return access.IdentityMethod{ID: i.ID.String(), Provider: i.ProviderSlug, ProviderEnabled: i.Works(featuresOf(on))}
}

// sessionResolver tells the identity context who a session cookie signs in.
type sessionResolver struct {
	authenticate *appaccess.AuthenticateSession
}

var _ appidentity.SessionResolver = sessionResolver{}

func (r sessionResolver) SessionOf(ctx context.Context, cookie string) (identity.MemberID, identity.SessionID, bool, error) {
	if cookie == "" {
		return identity.MemberID{}, identity.SessionID{}, false, nil
	}
	c, err := r.authenticate.Handle(ctx, cookie)
	if errors.Is(err, appaccess.ErrNoSession) || errors.Is(err, access.ErrSessionExpired) {
		return identity.MemberID{}, identity.SessionID{}, false, nil
	}
	if err != nil || c.Member == nil || c.Session == nil {
		return identity.MemberID{}, identity.SessionID{}, false, err
	}
	return id.FromBytes[identity.Member](c.Member.ID.Bytes()), id.FromBytes[identity.Session](c.Session.ID.Bytes()), true, nil
}

// enforcementProviders lets the access context check the auth providers the
// enforced domains name, which the identity context keeps.
type enforcementProviders struct{ store *pgidentity.Store }

var _ appaccess.EnforcementProviders = enforcementProviders{}

func (e enforcementProviders) EnforcementProvider(ctx context.Context, slug, domain string, on access.FeaturesOn) (appaccess.EnforcementProvider, bool, error) {
	p, err := e.store.Provider(ctx, slug)
	if errors.Is(err, appidentity.ErrNotFound) {
		return appaccess.EnforcementProvider{}, false, nil
	}
	if err != nil {
		return appaccess.EnforcementProvider{}, false, err
	}
	return appaccess.EnforcementProvider{Enabled: p.Works(featuresOf(on)), Vouches: p.VouchesForDomain(domain)}, true, nil
}

// providerSettings lets the identity context read what the auth settings,
// which the access context keeps, ask of a provider.
type providerSettings struct{ store *pgaccess.Store }

var _ appidentity.ProviderSettings = providerSettings{}

func (p providerSettings) LockProviderSettings(ctx context.Context, slug string) (appidentity.SettingsOfProvider, error) {
	s, err := p.store.LockAuthSettings(ctx)
	if err != nil {
		return appidentity.SettingsOfProvider{}, err
	}
	return settingsOf(s, slug), nil
}

// settingsOf returns what s asks of the provider with the slug.
func settingsOf(s access.AuthSettings, slug string) appidentity.SettingsOfProvider {
	return appidentity.SettingsOfProvider{
		LocalLoginEnabled: s.LocalLoginEnabled, EnforcedDomains: s.EnforcedDomainsOf(slug), Features: featuresOf(s.Features),
	}
}

func (p providerSettings) RevokeProviderSessions(ctx context.Context, slug string, at time.Time) (int, error) {
	return p.store.RevokeAllProviderSessions(ctx, slug, at)
}
