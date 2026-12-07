package identity

import (
	"net/url"
	"slices"
	"strings"

	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// OAuth2 is what an auth provider of kind OAuth2 is configured with. Plain
// OAuth2 has no discovery document and no ID token, so the provider names each
// address, and the fields of its user-info answer that say who signed in.
type OAuth2 struct {
	AuthorizationURL string
	TokenURL         string
	UserInfoURL      string
	ClientID         string
	// SealedClientSecret is the client secret, sealed under the instance's
	// secret key; its value is never read back through the API.
	SealedClientSecret string
	// Scopes may be empty: the provider then decides what it grants.
	Scopes []string
	// Claims name the top-level fields of the user-info answer.
	Claims               Claims
	RequireVerifiedEmail bool
}

// OAuth2Input is the OAuth2 part of a provider's creation.
type OAuth2Input struct {
	AuthorizationURL *string
	TokenURL         *string
	UserInfoURL      *string
	ClientID         *string
	ClientSecret     *secret.String
	// Scopes left nil asks for none; Claims left nil and the names left empty
	// take their defaults.
	Scopes               []string
	Claims               *Claims
	RequireVerifiedEmail bool
}

// The user-info fields an OAuth2 provider reads besides defaultClaims when it
// names none.
const (
	defaultSubjectField       = "id"
	defaultEmailVerifiedField = "email_verified"
)

// MovesSubjects reports whether the subjects of after may name other people
// than those of o: they are read from another address, or from another field.
func (o OAuth2) MovesSubjects(after OAuth2) bool {
	return o.UserInfoURL != after.UserInfoURL || o.Claims.Subject != after.Claims.Subject
}

// checkOAuth2Input returns in normalized with its defaults, noting each
// malformed field, and the refusal of the addresses that are not https.
func checkOAuth2Input(v *violations, in OAuth2Input) (OAuth2Input, error) {
	for _, address := range []struct {
		field string
		value **string
	}{
		{fieldAuthorizationURL, &in.AuthorizationURL}, {fieldTokenURL, &in.TokenURL}, {fieldUserInfoURL, &in.UserInfoURL},
	} {
		if *address.value != nil {
			*address.value = new(checkEndpointURL(v, address.field, **address.value))
		}
	}
	if in.ClientID != nil {
		in.ClientID = new(checkClientID(v, *in.ClientID))
	}
	if in.ClientSecret != nil {
		checkClientSecret(v, *in.ClientSecret)
	}
	in.Scopes = checkScopes(v, in.Scopes, nil)
	claims := withDefaultClaims(valueOf(in.Claims))
	if claims.Subject == "" {
		claims.Subject = defaultSubjectField
	}
	if claims.EmailVerified == "" {
		claims.EmailVerified = defaultEmailVerifiedField
	}
	in.Claims = new(checkOAuth2Claims(v, claims))
	return in, checkEndpointSchemes(valueOf(in.AuthorizationURL), valueOf(in.TokenURL), valueOf(in.UserInfoURL))
}

// change applies what change names of an OAuth2 provider to o, noting each
// malformed field, and returns the refusal of the addresses that are not
// https.
func (o *OAuth2) change(v *violations, change ProviderChange) error {
	before := *o
	if change.AuthorizationURL != nil {
		o.AuthorizationURL = checkEndpointURL(v, fieldAuthorizationURL, *change.AuthorizationURL)
	}
	if change.TokenURL != nil {
		o.TokenURL = checkEndpointURL(v, fieldTokenURL, *change.TokenURL)
	}
	if change.UserInfoURL != nil {
		o.UserInfoURL = checkEndpointURL(v, fieldUserInfoURL, *change.UserInfoURL)
	}
	if change.ClientID != nil {
		o.ClientID = checkClientID(v, *change.ClientID)
	}
	if change.ClientSecret != nil {
		checkClientSecret(v, *change.ClientSecret)
	} else if o.SealedClientSecret != "" && (o.TokenURL != before.TokenURL || o.ClientID != before.ClientID) {
		// The stored secret is presented at the token address as the client:
		// pointed elsewhere it would leave for a host its owner never chose.
		v.add("/client_secret", "required", "a change of the token URL or client id needs the client secret again", nil)
	}
	if change.Scopes != nil {
		o.Scopes = checkScopes(v, *change.Scopes, nil)
	}
	o.Claims = checkOAuth2Claims(v, change.Claims.applied(o.Claims))
	if change.RequireVerifiedEmail != nil {
		o.RequireVerifiedEmail = *change.RequireVerifiedEmail
	}
	return checkEndpointSchemes(o.AuthorizationURL, o.TokenURL, o.UserInfoURL)
}

func (o OAuth2) same(q OAuth2) bool {
	return o.AuthorizationURL == q.AuthorizationURL && o.TokenURL == q.TokenURL && o.UserInfoURL == q.UserInfoURL &&
		o.ClientID == q.ClientID && slices.Equal(o.Scopes, q.Scopes) && o.Claims == q.Claims && o.RequireVerifiedEmail == q.RequireVerifiedEmail
}

// VerifiesEmail reports whether the field an OAuth2 provider's c names as the
// verification speaks of the email field it names. The default one speaks of
// the default email field alone: another field may be one people set
// themselves, so it needs a verification named for it.
func (c Claims) VerifiesEmail() bool {
	return c.Email == defaultClaims.Email || c.EmailVerified != defaultEmailVerifiedField
}

// checkEndpointURL returns address trimmed, noting under field when it is not
// the URL of an endpoint. A query is part of the address some providers
// document, such as the fields a user-info request asks for. An empty fragment
// (a trailing #) is refused too: what a request adds to the address would end
// up behind it and never be sent.
func checkEndpointURL(v *violations, field, address string) string {
	address = strings.TrimSpace(address)
	u, err := url.Parse(address)
	if err != nil || !u.IsAbs() || u.Hostname() == "" || u.User != nil || strings.Contains(address, "#") || (u.Scheme != "https" && u.Scheme != "http") {
		v.add("/"+field, "invalid_url", "the address is an http or https URL without credentials or a fragment", nil)
	}
	return address
}

// checkEndpointSchemes refuses the addresses that are http away from a
// loopback address, naming each: the code, the client secret, the access token
// and who signed in travel through them.
func checkEndpointSchemes(authorization, token, userInfo string) error {
	const detail = "the provider's addresses must be https unless they are on a loopback address"
	var insecure []apperrors.Violation
	for _, address := range []struct{ field, value string }{
		{fieldAuthorizationURL, authorization}, {fieldTokenURL, token}, {fieldUserInfoURL, userInfo},
	} {
		if u, err := url.Parse(address.value); err == nil && u.Scheme == "http" && !IsLoopbackHost(u.Hostname()) {
			insecure = append(insecure, apperrors.Violation{Pointer: "/" + address.field, Code: "insecure_url", Detail: detail})
		}
	}
	if len(insecure) == 0 {
		return nil
	}
	return apperrors.Invalid("insecure_url", detail, insecure...)
}

func checkOAuth2Claims(v *violations, c Claims) Claims {
	c.Subject = checkClaimName(v, "/claims/subject", c.Subject)
	c.EmailVerified = checkClaimName(v, "/claims/email_verified", c.EmailVerified)
	return checkClaims(v, c)
}
