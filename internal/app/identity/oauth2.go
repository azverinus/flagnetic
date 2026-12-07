package identity

import (
	"context"
	"errors"
	"fmt"
	"sync"

	"github.com/azverinus/flagnetic/internal/domain/identity"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// OAuth2Config is what the instance presents to an OAuth2 provider as a
// client.
type OAuth2Config struct {
	// Preset is the provider whose shape the answers have, empty for one that
	// says all there is in its user info.
	Preset           identity.Preset
	AuthorizationURL string
	TokenURL         string
	UserInfoURL      string
	ClientID         string
	ClientSecret     secret.String
	RedirectURL      string
	Scopes           []string
	Claims           identity.Claims
	// AuthorizationParams are sent with the authorization request besides those
	// of the protocol.
	AuthorizationParams map[string]string
}

// ErrIDPFailed is an identity provider that let the person in and then did not
// say what its preset must know of them.
var ErrIDPFailed = errors.New("identity: the identity provider did not say who the person is in full")

// OAuth2Client speaks the OAuth2 authorization code flow with PKCE.
type OAuth2Client interface {
	// AuthorizationURL returns where a browser is sent to authenticate, for an
	// attempt with this state and code verifier.
	AuthorizationURL(cfg OAuth2Config, state, codeVerifier string) string
	// Exchange trades code for an access token and reads, with it, the fields
	// cfg names of the person it belongs to, and the addresses of their account
	// where the preset of cfg lists them; an error when they have no subject,
	// ErrIDPFailed when what the preset reads besides the user info could not be
	// read.
	Exchange(ctx context.Context, cfg OAuth2Config, code, codeVerifier string) (identity.VerifiedClaims, []identity.Address, error)
}

// OAuth2Prober asks an address of an OAuth2 provider for an answer.
type OAuth2Prober interface {
	// Probe returns the HTTP status address answers with, following no
	// redirect; an error when it does not answer.
	Probe(ctx context.Context, address string) (int, error)
}

// EndpointTested is what asking an address of an OAuth2 provider found.
type EndpointTested struct {
	// Status is the HTTP status it answered with, 0 when it did not.
	Status int
	// Failure is why it did not answer, empty when it did.
	Failure string
}

// Reachable reports whether the address answered.
func (e EndpointTested) Reachable() bool { return e.Failure == "" }

// values returns e as the refusal of an unreachable provider carries it.
func (e EndpointTested) values() map[string]any {
	if e.Reachable() {
		return map[string]any{"reachable": true, "status": e.Status}
	}
	return map[string]any{"reachable": false, "failure": e.Failure}
}

// OAuth2Tested is what testing an OAuth2 provider found of each address.
type OAuth2Tested struct {
	Authorization EndpointTested
	Token         EndpointTested
	UserInfo      EndpointTested
}

// oauth2Config is what p, an OAuth2 provider, is presented with.
func (d SignInDeps) oauth2Config(p identity.Provider) (OAuth2Config, error) {
	if d.BaseURL == nil {
		return OAuth2Config{}, errors.New("the instance has no public URL")
	}
	o := p.OAuth2
	plain, err := d.Opener.Open(secret.PurposeOAuth2ClientSecret, o.SealedClientSecret, providerSecretBinding(p.ID))
	if err != nil {
		return OAuth2Config{}, fmt.Errorf("opening the client secret of %s: %w", p.Slug, err)
	}
	return OAuth2Config{
		Preset: p.Preset, AuthorizationURL: o.AuthorizationURL, TokenURL: o.TokenURL, UserInfoURL: o.UserInfoURL,
		ClientID: o.ClientID, ClientSecret: secret.New(string(plain)), RedirectURL: identity.RedirectURI(d.BaseURL, p.Slug),
		Scopes: o.Scopes, Claims: o.Claims,
	}, nil
}

// testOAuth2 asks every address of o at once, so that one that hangs does not
// delay what the others say, and refuses provider_unreachable, reporting each,
// when one does not answer.
func (h *TestProvider) testOAuth2(ctx context.Context, o identity.OAuth2) (ProviderTested, error) {
	var (
		out OAuth2Tested
		wg  sync.WaitGroup
	)
	endpoints := []struct {
		field, address string
		tested         *EndpointTested
	}{
		{"authorization_url", o.AuthorizationURL, &out.Authorization}, {"token_url", o.TokenURL, &out.Token},
		{"userinfo_url", o.UserInfoURL, &out.UserInfo},
	}
	for _, e := range endpoints {
		wg.Go(func() {
			status, err := h.oauth2.Probe(ctx, e.address)
			if err != nil {
				e.tested.Failure = clip(err.Error(), maxFailureBytes)
				return
			}
			e.tested.Status = status
		})
	}
	wg.Wait()
	for _, e := range endpoints {
		if e.tested.Reachable() {
			continue
		}
		refusal := apperrors.BadGateway("provider_unreachable", "an address of the identity provider does not answer").
			WithExtension("failure", e.field+": "+e.tested.Failure)
		for _, each := range endpoints {
			refusal = refusal.WithExtension(each.field, each.tested.values())
		}
		return ProviderTested{}, refusal
	}
	return ProviderTested{OAuth2: &out}, nil
}
