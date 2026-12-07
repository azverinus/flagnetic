package management

import (
	"context"
	"slices"

	appidentity "github.com/azverinus/flagnetic/internal/app/identity"
	"github.com/azverinus/flagnetic/internal/domain/identity"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// redirectURI returns where the identity provider sends a browser back to
// after a sign-in through p, built from the instance's public URL; empty
// while the instance has none.
func (o Options) redirectURI(p identity.Provider) string {
	if o.BaseURL == nil {
		return ""
	}
	return identity.RedirectURI(o.BaseURL, p.Slug)
}

// samlURLs returns the addresses a SAML provider is registered with at its
// identity provider, empty while the instance has no public URL.
func (o Options) samlURLs(p identity.Provider) (acs, entity string) {
	if o.BaseURL == nil {
		return "", ""
	}
	return identity.ACSURL(o.BaseURL, p.Slug), identity.MetadataURL(o.BaseURL, p.Slug)
}

func idpCertificatesOut(m identity.IDPMetadata) []IdPCertificate {
	infos := m.CertificateInfos()
	out := make([]IdPCertificate, len(infos))
	for i, c := range infos {
		out[i] = IdPCertificate{Sha256: c.SHA256, NotAfter: c.NotAfter}
	}
	return out
}

func spCertificatesOut(c identity.SAML) []SPCertificate {
	certs := c.SPCertificates()
	out := make([]SPCertificate, len(certs))
	for i, cert := range certs {
		out[i] = SPCertificate{Sha256: cert.SHA256, NotAfter: cert.NotAfter, Status: SPCertificateStatus(cert.Status)}
	}
	return out
}

// given returns a pointer to s, nil for the empty string a draft holds for
// what it was not given yet.
func given(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// authProviderOut returns p as the API answers it, never with its secret.
func (a *api) authProviderOut(v appidentity.ProviderView) AuthProvider {
	p := v.Provider
	out := AuthProvider{
		Id: p.ID.Bytes(), Slug: p.Slug, Kind: AuthProviderKind(p.Kind), DisplayName: p.DisplayName, Enabled: p.Enabled, Domains: p.Domains,
		LinkByEmail: p.LinkByEmail, AutoProvision: p.AutoProvision, RequiredGroups: p.RequiredGroups, CreatedAt: p.CreatedAt, UpdatedAt: p.UpdatedAt,
		Version: p.Version, Icon: AuthProviderIcon(p.Icon), EnabledAt: p.EnabledAt, Complete: p.Complete(), Missing: p.Missing(),
		MemberCount: v.Usage.Members, LastSignInAt: v.Usage.LastSignInAt,
	}
	if p.Preset != "" {
		out.Preset = new(AuthProviderPreset(p.Preset))
	}
	if f := p.Feature(); f != "" {
		out.ExperimentalFeature = new(ExperimentalFeatureName(f))
	}
	if o := p.OIDC; o != nil {
		out.Issuer, out.ClientId, out.ClientSecretSet = given(o.Issuer), given(o.ClientID), new(o.SealedClientSecret != "")
		out.Scopes, out.RequireVerifiedEmail = &o.Scopes, &o.RequireVerifiedEmail
		out.Claims = &AuthProviderClaims{Email: o.Claims.Email, Name: o.Claims.Name, Groups: o.Claims.Groups}
	}
	if o := p.OAuth2; o != nil {
		out.AuthorizationUrl, out.TokenUrl, out.UserinfoUrl = given(o.AuthorizationURL), given(o.TokenURL), given(o.UserInfoURL)
		out.ClientId, out.ClientSecretSet = given(o.ClientID), new(o.SealedClientSecret != "")
		out.Scopes, out.RequireVerifiedEmail = &o.Scopes, &o.RequireVerifiedEmail
		out.Claims = &AuthProviderClaims{
			Subject: &o.Claims.Subject, Email: o.Claims.Email, EmailVerified: &o.Claims.EmailVerified, Name: o.Claims.Name, Groups: o.Claims.Groups,
		}
	}
	if c := p.SAML; c != nil {
		if c.IDP.EntityID != "" {
			out.IdpEntityId, out.IdpSsoUrl = &c.IDP.EntityID, &c.IDP.SSOURL
			out.IdpCertificates, out.IdpMetadataRefreshedAt = new(idpCertificatesOut(c.IDP)), &c.RefreshedAt
		}
		out.SignRequests, out.NameIdFormat = &c.SignRequests, new(SAMLNameIDFormat(c.NameIDFormat))
		out.Claims = &AuthProviderClaims{Email: c.Claims.Email, Name: c.Claims.Name, Groups: c.Claims.Groups}
		if c.MetadataURL != "" {
			out.IdpMetadataUrl = &c.MetadataURL
		}
		if acs, entity := a.opts.samlURLs(p); acs != "" {
			out.AcsUrl, out.EntityId, out.MetadataUrl = &acs, &entity, &entity
		}
		out.RotationPending, out.SpCertificates = new(c.RotationPending()), new(spCertificatesOut(*c))
		return out
	}
	if uri := a.opts.redirectURI(p); uri != "" {
		out.RedirectUri = &uri
	}
	return out
}

// ListAuthProviders answers the instance's auth providers.
func (a *api) ListAuthProviders(ctx context.Context, _ ListAuthProvidersRequestObject) (ListAuthProvidersResponseObject, error) {
	list, err := a.h.ListAuthProviders.Handle(ctx)
	if err != nil {
		return nil, err
	}
	return ListAuthProviders200JSONResponse{Items: each(list, a.authProviderOut)}, nil
}

// CreateAuthProvider adds an auth provider.
func (a *api) CreateAuthProvider(ctx context.Context, req CreateAuthProviderRequestObject) (CreateAuthProviderResponseObject, error) {
	b := *req.Body
	kind, preset := identity.Kind(valueOr(b.Kind, "")), identity.Preset(valueOr(b.Preset, ""))
	if err := identity.ForeignFields(identity.KindOf(kind, preset), createdFields(b)); err != nil {
		return nil, err
	}
	var (
		claims *identity.Claims
		icon   *identity.Icon
	)
	if c := b.Claims; c != nil {
		claims = &identity.Claims{
			Subject: valueOf(c.Subject), Email: valueOf(c.Email), EmailVerified: valueOf(c.EmailVerified), Name: valueOf(c.Name), Groups: valueOf(c.Groups),
		}
	}
	if b.Icon != nil {
		icon = new(identity.Icon(*b.Icon))
	}
	var clientSecret *secret.String
	if b.ClientSecret != nil {
		clientSecret = new(secret.New(*b.ClientSecret))
	}
	p, err := a.h.CreateAuthProvider.Handle(ctx, appidentity.CreateProviderCommand{
		Request: requestOf(ctx),
		Input: identity.ProviderInput{
			Slug: b.Slug, Kind: kind, Preset: preset, DisplayName: b.DisplayName, Icon: icon,
			Enabled: b.Enabled, Domains: valueOr(b.Domains, nil), LinkByEmail: valueOr(b.LinkByEmail, false), AutoProvision: valueOr(b.AutoProvision, false),
			RequiredGroups: valueOr(b.RequiredGroups, nil),
			OIDC: identity.OIDCInput{
				Issuer: b.Issuer, ClientID: b.ClientId, ClientSecret: clientSecret,
				Scopes:               valueOr(b.Scopes, nil),
				Claims:               claims,
				RequireVerifiedEmail: valueOr(b.RequireVerifiedEmail, true),
			},
			SAML: identity.SAMLInput{
				MetadataURL: b.IdpMetadataUrl, MetadataXML: b.IdpMetadataXml, SignRequests: valueOr(b.SignRequests, true),
				NameIDFormat: string(valueOr(b.NameIdFormat, "")),
				Claims:       valueOr(claims, identity.Claims{}),
			},
			OAuth2: identity.OAuth2Input{
				AuthorizationURL: b.AuthorizationUrl, TokenURL: b.TokenUrl, UserInfoURL: b.UserinfoUrl,
				ClientID: b.ClientId, ClientSecret: clientSecret, Scopes: valueOr(b.Scopes, nil), Claims: claims,
				RequireVerifiedEmail: valueOr(b.RequireVerifiedEmail, true),
			},
		},
	})
	if err != nil {
		return nil, err
	}
	return CreateAuthProvider201JSONResponse{Body: a.authProviderOut(p), Headers: CreateAuthProvider201ResponseHeaders{ETag: etag(p.Version)}}, nil
}

// createdFields names the properties of a provider's creation that not every
// kind of provider has, which the body sets.
func createdFields(b AuthProviderCreate) []string {
	claims := valueOr(b.Claims, AuthProviderClaimsPatch{})
	var out []string
	for name, set := range map[string]bool{
		"authorization_url": b.AuthorizationUrl != nil, "token_url": b.TokenUrl != nil, "userinfo_url": b.UserinfoUrl != nil,
		"claims/subject": claims.Subject != nil, "claims/email_verified": claims.EmailVerified != nil,
		"issuer": b.Issuer != nil, "client_id": b.ClientId != nil, "client_secret": b.ClientSecret != nil, "scopes": b.Scopes != nil,
		"require_verified_email": b.RequireVerifiedEmail != nil, "idp_metadata_url": b.IdpMetadataUrl != nil,
		"idp_metadata_xml": b.IdpMetadataXml != nil, "sign_requests": b.SignRequests != nil, "name_id_format": b.NameIdFormat != nil,
	} {
		if set {
			out = append(out, name)
		}
	}
	slices.Sort(out)
	return out
}

// GetAuthProvider answers an auth provider.
func (a *api) GetAuthProvider(ctx context.Context, req GetAuthProviderRequestObject) (GetAuthProviderResponseObject, error) {
	p, err := a.h.GetAuthProvider.Handle(ctx, req.Provider)
	if err != nil {
		return nil, err
	}
	return GetAuthProvider200JSONResponse{Body: a.authProviderOut(p), Headers: GetAuthProvider200ResponseHeaders{ETag: etag(p.Version)}}, nil
}

// UpdateAuthProvider edits an auth provider.
func (a *api) UpdateAuthProvider(ctx context.Context, req UpdateAuthProviderRequestObject) (UpdateAuthProviderResponseObject, error) {
	expected, err := ifMatch(req.Params.IfMatch)
	if err != nil {
		return nil, err
	}
	b := *req.Body
	change := identity.ProviderChange{
		DisplayName: b.DisplayName, Domains: b.Domains, LinkByEmail: b.LinkByEmail, AutoProvision: b.AutoProvision,
		RequiredGroups: b.RequiredGroups,
		Issuer:         b.Issuer, AuthorizationURL: b.AuthorizationUrl, TokenURL: b.TokenUrl, UserInfoURL: b.UserinfoUrl,
		ClientID: b.ClientId, Scopes: b.Scopes, RequireVerifiedEmail: b.RequireVerifiedEmail,
		IDPMetadataURL: b.IdpMetadataUrl, IDPMetadataXML: b.IdpMetadataXml, SignRequests: b.SignRequests,
	}
	if b.Icon != nil {
		change.Icon = new(identity.Icon(*b.Icon))
	}
	if b.NameIdFormat != nil {
		change.NameIDFormat = new(string(*b.NameIdFormat))
	}
	if b.ClientSecret != nil {
		change.ClientSecret = new(secret.New(*b.ClientSecret))
	}
	if c := b.Claims; c != nil {
		change.Claims = &identity.ClaimsChange{Subject: c.Subject, Email: c.Email, EmailVerified: c.EmailVerified, Name: c.Name, Groups: c.Groups}
	}
	p, err := a.h.UpdateAuthProvider.Handle(ctx, appidentity.UpdateProviderCommand{
		Slug: req.Provider, Change: change, Expected: expected, Request: requestOf(ctx),
	})
	if err != nil {
		return nil, err
	}
	return UpdateAuthProvider200JSONResponse{Body: a.authProviderOut(p), Headers: UpdateAuthProvider200ResponseHeaders{ETag: etag(p.Version)}}, nil
}

// DeleteAuthProvider deletes an auth provider nothing depends on.
func (a *api) DeleteAuthProvider(ctx context.Context, req DeleteAuthProviderRequestObject) (DeleteAuthProviderResponseObject, error) {
	if err := a.h.DeleteAuthProvider.Handle(ctx, appidentity.ProviderCommand{Slug: req.Provider, Request: requestOf(ctx)}); err != nil {
		return nil, err
	}
	return DeleteAuthProvider204Response{}, nil
}

// EnableAuthProvider enables an auth provider.
func (a *api) EnableAuthProvider(ctx context.Context, req EnableAuthProviderRequestObject) (EnableAuthProviderResponseObject, error) {
	p, err := a.h.EnableAuthProvider.Handle(ctx, appidentity.ProviderCommand{Slug: req.Provider, Request: requestOf(ctx)})
	if err != nil {
		return nil, err
	}
	return EnableAuthProvider200JSONResponse{Body: a.authProviderOut(p), Headers: EnableAuthProvider200ResponseHeaders{ETag: etag(p.Version)}}, nil
}

// DisableAuthProvider disables an auth provider.
func (a *api) DisableAuthProvider(ctx context.Context, req DisableAuthProviderRequestObject) (DisableAuthProviderResponseObject, error) {
	p, err := a.h.DisableAuthProvider.Handle(ctx, appidentity.ProviderCommand{Slug: req.Provider, Request: requestOf(ctx)})
	if err != nil {
		return nil, err
	}
	return DisableAuthProvider200JSONResponse{Body: a.authProviderOut(p), Headers: DisableAuthProvider200ResponseHeaders{ETag: etag(p.Version)}}, nil
}

// RotateAuthProviderCertificate starts the rotation of a SAML provider's SP
// certificate.
func (a *api) RotateAuthProviderCertificate(ctx context.Context, req RotateAuthProviderCertificateRequestObject) (RotateAuthProviderCertificateResponseObject, error) {
	p, err := a.h.RotateAuthProviderCertificate.Handle(ctx, appidentity.ProviderCommand{Slug: req.Provider, Request: requestOf(ctx)})
	if err != nil {
		return nil, err
	}
	return RotateAuthProviderCertificate200JSONResponse{Body: a.authProviderOut(p), Headers: RotateAuthProviderCertificate200ResponseHeaders{ETag: etag(p.Version)}}, nil
}

// CompleteAuthProviderCertificateRotation completes the rotation of a SAML
// provider's SP certificate.
func (a *api) CompleteAuthProviderCertificateRotation(ctx context.Context, req CompleteAuthProviderCertificateRotationRequestObject) (CompleteAuthProviderCertificateRotationResponseObject, error) {
	p, err := a.h.CompleteAuthProviderCertificateRotation.Handle(ctx, appidentity.ProviderCommand{Slug: req.Provider, Request: requestOf(ctx)})
	if err != nil {
		return nil, err
	}
	return CompleteAuthProviderCertificateRotation200JSONResponse{Body: a.authProviderOut(p), Headers: CompleteAuthProviderCertificateRotation200ResponseHeaders{ETag: etag(p.Version)}}, nil
}

func endpointTestOut(e appidentity.EndpointTested) *AuthProviderEndpointTest {
	return &AuthProviderEndpointTest{Reachable: e.Reachable(), Status: &e.Status}
}

// TestAuthProvider answers what an auth provider's discovery document or
// metadata says, or what each of its addresses answered.
func (a *api) TestAuthProvider(ctx context.Context, req TestAuthProviderRequestObject) (TestAuthProviderResponseObject, error) {
	tested, err := a.h.TestAuthProvider.Handle(ctx, req.Provider)
	if err != nil {
		return nil, err
	}
	if m := tested.SAML; m != nil {
		return TestAuthProvider200JSONResponse{IdpEntityId: &m.EntityID, IdpSsoUrl: &m.SSOURL, IdpCertificates: new(idpCertificatesOut(*m))}, nil
	}
	if o := tested.OAuth2; o != nil {
		return TestAuthProvider200JSONResponse{
			AuthorizationUrl: endpointTestOut(o.Authorization), TokenUrl: endpointTestOut(o.Token), UserinfoUrl: endpointTestOut(o.UserInfo),
		}, nil
	}
	d := tested.OIDC
	out := AuthProviderTest{
		Issuer: &d.Issuer, AuthorizationEndpoint: &d.AuthorizationEndpoint, TokenEndpoint: &d.TokenEndpoint, JwksUri: &d.JWKSURI,
	}
	if d.UserinfoEndpoint != "" {
		out.UserinfoEndpoint = &d.UserinfoEndpoint
	}
	if len(d.ScopesSupported) > 0 {
		out.ScopesSupported = &d.ScopesSupported
	}
	if len(d.CodeChallengeMethodsSupported) > 0 {
		out.CodeChallengeMethodsSupported = &d.CodeChallengeMethodsSupported
	}
	return TestAuthProvider200JSONResponse(out), nil
}
