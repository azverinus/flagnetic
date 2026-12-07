// Package identity holds the rules of the integrations that reach outside
// the instance to know who a person is: the auth providers an instance
// admin configures, and, as they arrive, the identities, sign-in attempts and
// directory provisioning built on them.
package identity

import (
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// ProviderID identifies an auth provider.
type ProviderID = id.Of[Provider]

// Kind is the protocol an auth provider speaks.
type Kind string

// The kinds of auth provider.
const (
	// KindOIDC is an OpenID Connect provider, discovered from its issuer.
	KindOIDC Kind = "oidc"
	// KindSAML is a SAML 2.0 provider, configured from its metadata.
	KindSAML Kind = "saml"
	// KindOAuth2 is a plain OAuth2 provider, which says who signed in through
	// a user-info address of its own shape.
	KindOAuth2 Kind = "oauth2"
)

var kinds = []Kind{KindOIDC, KindSAML, KindOAuth2}

// Claims name the claims of an OIDC provider's tokens, the attributes of a
// SAML provider's assertions or the fields of an OAuth2 provider's user info
// that carry what the instance reads of a person.
type Claims struct {
	// Subject and EmailVerified are an OAuth2 provider's alone, empty for the
	// others, whose protocols say where the two are.
	Subject       string
	Email         string
	EmailVerified string
	Name          string
	Groups        string
}

// The claim names a provider reads when it names none.
var defaultClaims = Claims{Email: "email", Name: "name", Groups: "groups"}

// defaultScopes are what an OIDC provider is asked for when it names none.
var defaultScopes = []string{"openid", "email", "profile"}

// OIDC is what an auth provider of kind OIDC is configured with.
type OIDC struct {
	// Issuer is the provider's issuer URL, from which its discovery document
	// is fetched.
	Issuer   string
	ClientID string
	// SealedClientSecret is the client secret, sealed under the instance's
	// secret key; its value is never read back through the API.
	SealedClientSecret   string
	Scopes               []string
	Claims               Claims
	RequireVerifiedEmail bool
}

// Provider is an auth provider: one identity provider members can sign in
// through, vouching for the email domains it names.
type Provider struct {
	ID ProviderID
	// Slug names the provider in sign-in buttons and in its redirect URI. It
	// never changes.
	Slug string
	Kind Kind
	// Preset is the well-known identity provider it was created from, empty
	// for one configured by hand. It never changes.
	Preset      Preset
	DisplayName string
	Icon        Icon
	// Enabled is only ever true of a complete provider; a disabled one may be
	// a draft, whose missing fields are empty.
	Enabled bool
	// EnabledAt is when it was last enabled, nil while it is disabled.
	EnabledAt *time.Time
	// Domains are the email domains the provider vouches for, lowercase: each
	// a domain, or a mask such as *.example.com for its subdomains.
	Domains       []string
	LinkByEmail   bool
	AutoProvision bool
	// RequiredGroups are the groups of which a person must claim at least one
	// to sign in, named as the directory does; empty admits everybody the
	// other rules do. They decide who gets in, group mappings what they may do.
	RequiredGroups []string
	// One of them is set, for the provider's kind.
	OIDC      *OIDC
	SAML      *SAML
	OAuth2    *OAuth2
	CreatedAt time.Time
	UpdatedAt time.Time
	Version   int64
}

// ProviderInput is what an instance admin chooses of a provider when it is
// created. What a nil field or nil Domains leaves out can be given later,
// before the provider is enabled; what is given must be valid.
type ProviderInput struct {
	Slug string
	// Kind may be empty when Preset is not: the preset sets it.
	Kind        Kind
	Preset      Preset
	DisplayName string
	// Icon left nil takes its default.
	Icon *Icon
	// Enabled left nil enables a complete provider and leaves one that still
	// lacks something a disabled draft.
	Enabled       *bool
	Domains       []string
	LinkByEmail   bool
	AutoProvision bool
	// RequiredGroups left nil requires none.
	RequiredGroups []string
	// What a provider of each kind is configured with; only the one of Kind is
	// read.
	OIDC   OIDCInput
	SAML   SAMLInput
	OAuth2 OAuth2Input
}

// OIDCInput is the OIDC part of a provider's creation.
type OIDCInput struct {
	Issuer       *string
	ClientID     *string
	ClientSecret *secret.String
	// Scopes, Claims left nil and the claim names left empty take their
	// defaults.
	Scopes               []string
	Claims               *Claims
	RequireVerifiedEmail bool
}

// ClaimsChange names the claims an edit renames; a nil one is left as it is.
type ClaimsChange struct {
	Subject       *string
	Email         *string
	EmailVerified *string
	Name          *string
	Groups        *string
}

// ProviderChange is an edit of a provider; a nil field is left as it is. The
// slug, the kind and the preset never change, and enabling is a decision of
// its own.
type ProviderChange struct {
	DisplayName   *string
	Icon          *Icon
	Domains       *[]string
	LinkByEmail   *bool
	AutoProvision *bool
	// RequiredGroups replaces the list; an empty one requires none.
	RequiredGroups *[]string

	Issuer *string
	// The addresses of an OAuth2 provider.
	AuthorizationURL *string
	TokenURL         *string
	UserInfoURL      *string
	ClientID         *string
	// ClientSecret replaces the stored secret; nil keeps it.
	ClientSecret         *secret.String
	Scopes               *[]string
	Claims               *ClaimsChange
	RequireVerifiedEmail *bool

	// IDPMetadataURL and IDPMetadataXML replace where a SAML provider's
	// metadata comes from; each clears the other.
	IDPMetadataURL *string
	IDPMetadataXML *string
	SignRequests   *bool
	NameIDFormat   *string
}

// reservedSlug is no provider's slug: /sso/complete/{attempt} completes a
// sign-in where /sso/{provider}/start would name a provider.
const reservedSlug = "complete"

const (
	maxDisplayNameLength = 200
	maxClientIDLength    = 512
	maxClientSecretBytes = 4096
	maxClaimNameLength   = 256
	maxScopes            = 50
	maxScopeLength       = 256
)

var (
	slugPattern = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,63}$`)

	errInsecureIssuer = insecureURL("/issuer", "the issuer must be https unless it is on a loopback address")
)

// insecureURL refuses an address that is http where it must be https.
func insecureURL(pointer, detail string) error {
	return apperrors.Invalid("insecure_url", detail, apperrors.Violation{Pointer: pointer, Code: "insecure_url", Detail: detail})
}

// errUnsupportedKind refuses a kind of provider the instance does not offer.
var errUnsupportedKind = apperrors.Violation{
	Pointer: "/kind", Code: "unsupported_kind", Detail: "the kind must be oidc, saml or oauth2",
	Params: map[string]any{"allowed": kinds},
}

type violations []apperrors.Violation

func (v *violations) add(pointer, code, detail string, params map[string]any) {
	*v = append(*v, apperrors.Violation{Pointer: pointer, Code: code, Detail: detail, Params: params})
}

func (v violations) err() error {
	if len(v) == 0 {
		return nil
	}
	return apperrors.Invalid("invalid_auth_provider", "the auth provider breaks a rule; the violations name each field", v...)
}

// CheckProviderInput returns in normalized, its preset's fields, its defaults
// and whether it is enabled filled in, or the refusal of the first rule it
// breaks, in this order: a field its preset fixes (preset_fixed), a malformed
// field (invalid_auth_provider, naming every one), an address of the identity
// provider that is not https and not on a loopback address (insecure_url), a provider
// asked to be enabled that lacks something (provider_incomplete, naming what
// in missing).
func CheckProviderInput(in ProviderInput) (ProviderInput, error) {
	in, err := in.withPreset()
	if err != nil {
		return in, err
	}
	var v violations
	in.Slug = strings.TrimSpace(in.Slug)
	if !slugPattern.MatchString(in.Slug) {
		v.add("/slug", "invalid_slug", "a slug starts with a lowercase letter and has 1 to 64 lowercase letters, digits, hyphens and underscores", nil)
	} else if in.Slug == reservedSlug {
		v.add("/slug", "reserved_slug", "the slug "+reservedSlug+" is reserved; the address that completes a sign-in is /sso/"+reservedSlug+"/…", nil)
	}
	checkPreset(&v, in.Preset)
	if !slices.Contains(kinds, in.Kind) && (in.Kind != "" || in.Preset == "") {
		v = append(v, errUnsupportedKind)
	}
	in.DisplayName = checkDisplayName(&v, in.DisplayName)
	if in.Icon == nil {
		in.Icon = new(DefaultIcon(in.Kind, in.Preset))
	}
	checkIcon(&v, *in.Icon)
	if in.Domains != nil {
		in.Domains = checkDomains(&v, in.Domains)
	}
	in.RequiredGroups = checkRequiredGroups(&v, in.RequiredGroups)
	var schemeErr error
	switch in.Kind {
	case KindOIDC:
		in.OIDC, schemeErr = checkOIDCInput(&v, in.OIDC)
	case KindSAML:
		in.SAML, schemeErr = checkSAMLInput(&v, in.SAML)
	case KindOAuth2:
		in.OAuth2, schemeErr = checkOAuth2Input(&v, in.OAuth2)
	}
	if err = v.err(); err != nil {
		return in, err
	}
	if schemeErr != nil {
		return in, schemeErr
	}
	missing := in.missing()
	if in.Enabled == nil {
		in.Enabled = new(len(missing) == 0)
	}
	if *in.Enabled && len(missing) > 0 {
		return in, apperrors.Invalid(codeIncomplete,
			"the auth provider cannot be created enabled while it lacks what missing names; give it, or create the provider disabled").
			WithExtension("missing", missing)
	}
	return in, nil
}

// checkOIDCInput returns in normalized with its defaults, noting each malformed
// field, and the refusal of an issuer that is not https.
func checkOIDCInput(v *violations, in OIDCInput) (OIDCInput, error) {
	var schemeErr error
	if in.Issuer != nil {
		in.Issuer = new(checkIssuer(v, *in.Issuer))
		schemeErr = checkIssuerScheme(*in.Issuer)
	}
	if in.ClientID != nil {
		in.ClientID = new(checkClientID(v, *in.ClientID))
	}
	if in.ClientSecret != nil {
		checkClientSecret(v, *in.ClientSecret)
	}
	in.Scopes = checkScopes(v, in.Scopes, defaultScopes)
	in.Claims = new(checkClaims(v, withDefaultClaims(valueOf(in.Claims))))
	return in, schemeErr
}

// CheckChange returns the refusal of the first rule change breaks applied to
// p, in the order CheckProviderInput judges a creation, and the provider with
// the change applied and normalized. A change gives a field a value or leaves
// it, and never empties one, so a complete provider stays complete.
func (p Provider) CheckChange(change ProviderChange) (Provider, error) {
	if err := ForeignFields(p.Kind, change.given()); err != nil {
		return p, err
	}
	if err := p.checkPresetChange(change); err != nil {
		return p, err
	}
	var v violations
	q := p.clone()
	if change.DisplayName != nil {
		q.DisplayName = checkDisplayName(&v, *change.DisplayName)
	}
	if change.Icon != nil {
		q.Icon = *change.Icon
		checkIcon(&v, q.Icon)
	}
	if change.Domains != nil {
		q.Domains = checkDomains(&v, *change.Domains)
	}
	if change.LinkByEmail != nil {
		q.LinkByEmail = *change.LinkByEmail
	}
	if change.AutoProvision != nil {
		q.AutoProvision = *change.AutoProvision
	}
	if change.RequiredGroups != nil {
		q.RequiredGroups = checkRequiredGroups(&v, *change.RequiredGroups)
	}
	var schemeErr error
	if q.OIDC != nil {
		schemeErr = q.OIDC.change(&v, change)
	}
	if q.SAML != nil {
		schemeErr = q.SAML.change(&v, change)
	}
	if q.OAuth2 != nil {
		schemeErr = q.OAuth2.change(&v, change)
	}
	if err := v.err(); err != nil {
		return p, err
	}
	if schemeErr != nil {
		return p, schemeErr
	}
	return q, nil
}

// change applies what change names of an OIDC provider to o, noting each
// malformed field, and returns the refusal of an issuer that is not https.
func (o *OIDC) change(v *violations, change ProviderChange) error {
	before := *o
	var schemeErr error
	if change.Issuer != nil {
		o.Issuer = checkIssuer(v, *change.Issuer)
		schemeErr = checkIssuerScheme(o.Issuer)
	}
	if change.ClientID != nil {
		o.ClientID = checkClientID(v, *change.ClientID)
	}
	if change.ClientSecret != nil {
		checkClientSecret(v, *change.ClientSecret)
	} else if o.SealedClientSecret != "" && (o.Issuer != before.Issuer || o.ClientID != before.ClientID) {
		// The stored secret is presented to the issuer's endpoints
		// as the client: pointed at another issuer or client it
		// would leave for a host its owner never chose.
		v.add("/client_secret", "required", "a change of issuer or client id needs the client secret again", nil)
	}
	if change.Scopes != nil {
		o.Scopes = checkScopes(v, *change.Scopes, defaultScopes)
	}
	o.Claims = checkClaims(v, change.Claims.applied(o.Claims))
	if change.RequireVerifiedEmail != nil {
		o.RequireVerifiedEmail = *change.RequireVerifiedEmail
	}
	return schemeErr
}

// applied returns claims with those c renames.
func (c *ClaimsChange) applied(claims Claims) Claims {
	if c == nil {
		return claims
	}
	if c.Subject != nil {
		claims.Subject = *c.Subject
	}
	if c.Email != nil {
		claims.Email = *c.Email
	}
	if c.EmailVerified != nil {
		claims.EmailVerified = *c.EmailVerified
	}
	if c.Name != nil {
		claims.Name = *c.Name
	}
	if c.Groups != nil {
		claims.Groups = *c.Groups
	}
	return claims
}

// given names the fields the change sets that not every kind of provider has,
// as ForeignFields takes them, in alphabetical order.
func (c ProviderChange) given() []string {
	claims := valueOf(c.Claims)
	var out []string
	for name, set := range map[string]bool{
		fieldAuthorizationURL: c.AuthorizationURL != nil, fieldTokenURL: c.TokenURL != nil, fieldUserInfoURL: c.UserInfoURL != nil,
		"claims/subject": claims.Subject != nil, "claims/email_verified": claims.EmailVerified != nil,
		"issuer": c.Issuer != nil, "client_id": c.ClientID != nil, "client_secret": c.ClientSecret != nil,
		"scopes": c.Scopes != nil, "require_verified_email": c.RequireVerifiedEmail != nil,
		"idp_metadata_url": c.IDPMetadataURL != nil, "idp_metadata_xml": c.IDPMetadataXML != nil,
		"sign_requests": c.SignRequests != nil, "name_id_format": c.NameIDFormat != nil,
	} {
		if set {
			out = append(out, name)
		}
	}
	slices.Sort(out)
	return out
}

// MetadataChanged reports whether change names where the metadata comes from,
// so the metadata must be read again.
func (c ProviderChange) MetadataChanged() bool {
	return c.IDPMetadataURL != nil || c.IDPMetadataXML != nil
}

// Same reports whether q configures the provider p does, apart from p's
// sealed client secret, which a change replaces or leaves.
func (p Provider) Same(q Provider) bool {
	if p.DisplayName != q.DisplayName || p.Icon != q.Icon || p.LinkByEmail != q.LinkByEmail || p.AutoProvision != q.AutoProvision ||
		!slices.Equal(p.Domains, q.Domains) || !slices.Equal(p.RequiredGroups, q.RequiredGroups) || p.Kind != q.Kind {
		return false
	}
	if p.OAuth2 != nil {
		return p.OAuth2.same(*q.OAuth2)
	}
	if p.SAML != nil {
		a, b := p.SAML, q.SAML
		return b != nil && a.MetadataURL == b.MetadataURL && a.MetadataXML == b.MetadataXML && a.SignRequests == b.SignRequests &&
			a.NameIDFormat == b.NameIDFormat && a.Claims == b.Claims
	}
	a, b := p.OIDC, q.OIDC
	return a.Issuer == b.Issuer && a.ClientID == b.ClientID && slices.Equal(a.Scopes, b.Scopes) && a.Claims == b.Claims &&
		a.RequireVerifiedEmail == b.RequireVerifiedEmail
}

func (p Provider) clone() Provider {
	p.Domains, p.RequiredGroups = slices.Clone(p.Domains), slices.Clone(p.RequiredGroups)
	if p.OIDC != nil {
		o := *p.OIDC
		o.Scopes = slices.Clone(o.Scopes)
		p.OIDC = &o
	}
	if p.SAML != nil {
		s := *p.SAML
		s.IDP.Certificates = slices.Clone(s.IDP.Certificates)
		p.SAML = &s
	}
	if p.OAuth2 != nil {
		o := *p.OAuth2
		o.Scopes = slices.Clone(o.Scopes)
		p.OAuth2 = &o
	}
	return p
}

// WithSealedClientSecret returns p with the client secret sealed as sealed; p
// is of a kind that has one.
func (p Provider) WithSealedClientSecret(sealed string) Provider {
	p = p.clone()
	if p.OAuth2 != nil {
		p.OAuth2.SealedClientSecret = sealed
	} else {
		p.OIDC.SealedClientSecret = sealed
	}
	return p
}

// New returns the provider in names, as its first version made at now with
// its client secret sealed as sealed, empty when in gives none. in must have passed CheckProviderInput.
func New(providerID ProviderID, in ProviderInput, sealed string, now time.Time) Provider {
	p := Provider{
		ID: providerID, Slug: in.Slug, Kind: in.Kind, Preset: in.Preset, DisplayName: in.DisplayName, Icon: valueOf(in.Icon),
		Domains: slices.Clone(in.Domains), LinkByEmail: in.LinkByEmail, AutoProvision: in.AutoProvision,
		RequiredGroups: slices.Clone(in.RequiredGroups), CreatedAt: now, UpdatedAt: now, Version: 1,
	}
	if p.Domains == nil {
		p.Domains = []string{}
	}
	if valueOf(in.Enabled) {
		p.Enabled, p.EnabledAt = true, &now
	}
	if in.Kind == KindOIDC {
		p.OIDC = &OIDC{
			Issuer: valueOf(in.OIDC.Issuer), ClientID: valueOf(in.OIDC.ClientID), SealedClientSecret: sealed, Scopes: in.OIDC.Scopes,
			Claims: valueOf(in.OIDC.Claims), RequireVerifiedEmail: in.OIDC.RequireVerifiedEmail,
		}
	}
	if o := in.OAuth2; in.Kind == KindOAuth2 {
		p.OAuth2 = &OAuth2{
			AuthorizationURL: valueOf(o.AuthorizationURL), TokenURL: valueOf(o.TokenURL), UserInfoURL: valueOf(o.UserInfoURL),
			ClientID: valueOf(o.ClientID), SealedClientSecret: sealed, Scopes: o.Scopes, Claims: valueOf(o.Claims),
			RequireVerifiedEmail: o.RequireVerifiedEmail,
		}
	}
	return p
}

// valueOf returns what p points at, the zero value for nil.
func valueOf[T any](p *T) T {
	if p == nil {
		var zero T
		return zero
	}
	return *p
}

// Enable returns p enabled at now, and whether that changed it. A provider
// that lacks something is refused provider_incomplete, naming what in
// missing: a half-configured one never reaches the sign-in page.
func (p Provider) Enable(now time.Time) (Provider, bool, error) {
	if p.Enabled {
		return p, false, nil
	}
	if missing := p.Missing(); len(missing) > 0 {
		return p, false, errIncomplete("the auth provider cannot be enabled while it lacks what missing names", missing)
	}
	p.Enabled, p.EnabledAt, p.UpdatedAt, p.Version = true, &now, now, p.Version+1
	return p, true, nil
}

// Disable returns p disabled at now, and whether that changed it.
func (p Provider) Disable(now time.Time) (Provider, bool) {
	if !p.Enabled {
		return p, false
	}
	p.Enabled, p.EnabledAt, p.UpdatedAt, p.Version = false, nil, now, p.Version+1
	return p, true
}

func checkDisplayName(v *violations, name string) string {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > maxDisplayNameLength {
		v.add("/display_name", "invalid_display_name", "a display name has 1 to 200 characters and is not blank",
			map[string]any{"min": 1, "max": maxDisplayNameLength})
	}
	return name
}

// checkIssuer returns issuer trimmed, noting each way it is not the URL of a
// host: relative, without a host, naming a user, a query or a fragment.
func checkIssuer(v *violations, issuer string) string {
	issuer = strings.TrimSpace(issuer)
	u, err := url.Parse(issuer)
	if err != nil || !u.IsAbs() || u.Host == "" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" ||
		(u.Scheme != "https" && u.Scheme != "http") {
		v.add("/issuer", "invalid_issuer", "an issuer is the http or https URL of the identity provider, without credentials, a query or a fragment", nil)
	}
	return issuer
}

// checkIssuerScheme refuses an issuer that is http where the address is not a
// loopback one: its discovery document, which names where tokens are signed
// and sent, could be altered in transit. Private networks are allowed, since
// only an instance admin configures a provider.
func checkIssuerScheme(issuer string) error {
	u, err := url.Parse(issuer)
	if err != nil || u.Scheme != "http" || IsLoopbackHost(u.Hostname()) {
		return nil
	}
	return errInsecureIssuer
}

// IsLoopbackHost reports whether host is localhost or a loopback address.
func IsLoopbackHost(host string) bool {
	host = strings.TrimSuffix(strings.ToLower(host), ".")
	if host == "localhost" {
		return true
	}
	addr, err := netip.ParseAddr(host)
	return err == nil && addr.Unmap().IsLoopback()
}

func checkClientID(v *violations, clientID string) string {
	clientID = strings.TrimSpace(clientID)
	if clientID == "" || len(clientID) > maxClientIDLength {
		v.add("/client_id", "invalid_client_id", "a client ID has 1 to 512 bytes and is not blank", map[string]any{"min": 1, "max": maxClientIDLength})
	}
	return clientID
}

// CheckClientSecret refuses a client secret that is blank or over 4096 bytes.
func CheckClientSecret(s secret.String) error {
	var v violations
	checkClientSecret(&v, s)
	return v.err()
}

func checkClientSecret(v *violations, s secret.String) {
	if value := s.Reveal(); strings.TrimSpace(value) == "" || len(value) > maxClientSecretBytes {
		v.add("/client_secret", "invalid_client_secret", "a client secret has 1 to 4096 bytes and is not blank",
			map[string]any{"min": 1, "max": maxClientSecretBytes})
	}
}

// checkScopes returns scopes without repeats, defaults when none are named;
// never nil.
func checkScopes(v *violations, scopes, defaults []string) []string {
	if len(scopes) == 0 {
		return append([]string{}, defaults...)
	}
	if len(scopes) > maxScopes {
		v.add("/scopes", "too_many_scopes", "a provider asks for at most 50 scopes", map[string]any{"max": maxScopes})
		return scopes
	}
	out := make([]string, 0, len(scopes))
	for i, s := range scopes {
		if s == "" || len(s) > maxScopeLength || strings.IndexFunc(s, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) >= 0 {
			v.add("/scopes/"+strconv.Itoa(i), "invalid_scope", "a scope is a token of up to 256 bytes without whitespace", nil)
			continue
		}
		if !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	return out
}

func withDefaultClaims(c Claims) Claims {
	if c.Email == "" {
		c.Email = defaultClaims.Email
	}
	if c.Name == "" {
		c.Name = defaultClaims.Name
	}
	if c.Groups == "" {
		c.Groups = defaultClaims.Groups
	}
	return c
}

func checkClaims(v *violations, c Claims) Claims {
	c.Email = checkClaimName(v, "/claims/email", c.Email)
	c.Name = checkClaimName(v, "/claims/name", c.Name)
	c.Groups = checkClaimName(v, "/claims/groups", c.Groups)
	return c
}

func checkClaimName(v *violations, pointer, name string) string {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > maxClaimNameLength {
		v.add(pointer, "invalid_claim", "a claim name has 1 to 256 bytes and is not blank", map[string]any{"min": 1, "max": maxClaimNameLength})
	}
	return name
}
