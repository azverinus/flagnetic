package identity

import (
	"slices"

	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
)

// The fields a provider cannot be enabled without, as the API names them. A
// SAML provider's metadata comes from either of two fields, so it is named
// for what it is.
const (
	fieldIssuer           = "issuer"
	fieldAuthorizationURL = "authorization_url"
	fieldTokenURL         = "token_url"
	fieldUserInfoURL      = "userinfo_url"
	fieldClientID         = "client_id"
	fieldClientSecret     = "client_secret"
	fieldIDPMetadata      = "idp_metadata"
	fieldDomains          = "domains"
)

// held says which of the fields a provider needs it has.
type held struct {
	issuer                                  bool
	authorizationURL, tokenURL, userInfoURL bool
	clientID, clientSecret                  bool
	idpMetadata                             bool
	domains                                 bool
}

// missing names what a provider of kind still needs, the connection first; it
// is empty, never nil, when the provider is complete.
func (h held) missing(kind Kind) []string {
	out := []string{}
	need := func(has bool, field string) {
		if !has {
			out = append(out, field)
		}
	}
	switch kind {
	case KindSAML:
		need(h.idpMetadata, fieldIDPMetadata)
	case KindOAuth2:
		need(h.authorizationURL, fieldAuthorizationURL)
		need(h.tokenURL, fieldTokenURL)
		need(h.userInfoURL, fieldUserInfoURL)
	default:
		need(h.issuer, fieldIssuer)
	}
	if kind != KindSAML {
		need(h.clientID, fieldClientID)
		need(h.clientSecret, fieldClientSecret)
	}
	need(h.domains, fieldDomains)
	return out
}

// Missing names the fields p still needs before it can be enabled, as the API
// calls them; empty when p is complete.
func (p Provider) Missing() []string {
	h := held{domains: len(p.Domains) > 0}
	if o := p.OIDC; o != nil {
		h.issuer, h.clientID, h.clientSecret = o.Issuer != "", o.ClientID != "", o.SealedClientSecret != ""
	}
	if s := p.SAML; s != nil {
		h.idpMetadata = s.IDP.EntityID != ""
	}
	if o := p.OAuth2; o != nil {
		h.authorizationURL, h.tokenURL, h.userInfoURL = o.AuthorizationURL != "", o.TokenURL != "", o.UserInfoURL != ""
		h.clientID, h.clientSecret = o.ClientID != "", o.SealedClientSecret != ""
	}
	return h.missing(p.Kind)
}

// Complete reports whether p has everything a sign-in through it needs.
func (p Provider) Complete() bool { return len(p.Missing()) == 0 }

func (in ProviderInput) missing() []string {
	h := held{
		issuer: in.OIDC.Issuer != nil, clientID: in.OIDC.ClientID != nil, clientSecret: in.OIDC.ClientSecret != nil,
		idpMetadata: in.SAML.HasMetadata(), domains: len(in.Domains) > 0,
	}
	if o := in.OAuth2; in.Kind == KindOAuth2 {
		h.authorizationURL, h.tokenURL, h.userInfoURL = o.AuthorizationURL != nil, o.TokenURL != nil, o.UserInfoURL != nil
		h.clientID, h.clientSecret = o.ClientID != nil, o.ClientSecret != nil
	}
	return h.missing(in.Kind)
}

const codeIncomplete = "provider_incomplete"

// errIncomplete refuses, as a conflict with what the provider is, something it
// cannot do while it lacks missing.
func errIncomplete(detail string, missing []string) error {
	return apperrors.Conflict(codeIncomplete, detail).WithExtension("missing", missing)
}

// CheckTestable refuses provider_incomplete a provider that does not know its
// identity provider yet, so there is no address to test. What else it lacks
// does not matter: the test reads only what the identity provider publishes,
// or asks each address of an OAuth2 provider, which must know them all.
func (p Provider) CheckTestable() error {
	if o := p.OAuth2; o != nil && o.AuthorizationURL != "" && o.TokenURL != "" && o.UserInfoURL != "" {
		return nil
	}
	if (p.OIDC != nil && p.OIDC.Issuer != "") || (p.SAML != nil && p.SAML.IDP.EntityID != "") {
		return nil
	}
	return errIncomplete("the auth provider names no identity provider to test yet; missing names what it lacks", p.Missing())
}

// CheckConnected refuses provider_incomplete a provider a test sign-in cannot
// go through: it lacks something of its connection to the identity provider.
// The domains are no part of it: without them the test shows whom the provider
// would refuse, which helps to choose them.
func (p Provider) CheckConnected() error {
	missing := p.Missing()
	if !slices.ContainsFunc(missing, func(field string) bool { return field != fieldDomains }) {
		return nil
	}
	return errIncomplete("a test sign-in needs the auth provider's connection; missing names what it lacks", missing)
}
