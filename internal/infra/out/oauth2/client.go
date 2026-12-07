// Package oauth2 is the outbound adapter to identity providers that speak
// plain OAuth2, built on golang.org/x/oauth2.
package oauth2

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"

	"golang.org/x/oauth2"

	appidentity "github.com/azverinus/flagnetic/internal/app/identity"
	"github.com/azverinus/flagnetic/internal/domain/identity"
	"github.com/azverinus/flagnetic/internal/infra/out/idphttp"
)

// Client signs people in through OAuth2 providers.
type Client struct {
	http *http.Client
	// probe is http following no redirect.
	probe *http.Client
}

var (
	_ appidentity.OAuth2Client = (*Client)(nil)
	_ appidentity.OAuth2Prober = (*Client)(nil)
)

// NewClient returns a client that makes its requests to providers as
// idphttp's client does.
func NewClient() *Client { return over(idphttp.NewClient()) }

// WithTransport returns c sending its requests over transport, for a test to
// answer for a provider whose addresses a preset fixes; c itself when nil.
func (c *Client) WithTransport(transport http.RoundTripper) *Client {
	if transport == nil {
		return c
	}
	return over(idphttp.NewClientOver(transport))
}

func over(client *http.Client) *Client {
	probe := *client
	probe.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &Client{http: client, probe: &probe}
}

func configOf(cfg appidentity.OAuth2Config) oauth2.Config {
	endpoint := oauth2.Endpoint{AuthURL: cfg.AuthorizationURL, TokenURL: cfg.TokenURL}
	if cfg.Preset != "" {
		// Both presets document the client's credentials in the body. Elsewhere
		// they are tried in a header first, and again in the body when refused.
		endpoint.AuthStyle = oauth2.AuthStyleInParams
	}
	return oauth2.Config{
		ClientID: cfg.ClientID, ClientSecret: cfg.ClientSecret.Reveal(), RedirectURL: cfg.RedirectURL, Scopes: cfg.Scopes, Endpoint: endpoint,
	}
}

// AuthorizationURL returns where a browser is sent to authenticate: the
// authorization code flow with the state and a PKCE S256 challenge of
// codeVerifier.
func (c *Client) AuthorizationURL(cfg appidentity.OAuth2Config, state, codeVerifier string) string {
	params := []oauth2.AuthCodeOption{oauth2.S256ChallengeOption(codeVerifier)}
	for name, value := range cfg.AuthorizationParams {
		params = append(params, oauth2.SetAuthURLParam(name, value))
	}
	oc := configOf(cfg)
	return oc.AuthCodeURL(state, params...)
}

// Exchange trades code for an access token and asks the user-info address, and
// whatever else the preset of cfg reads, whom it belongs to. What it answers is
// trusted as the provider's word: it was fetched from the address an instance
// admin or the preset named, with a token issued to this client for this
// attempt's code.
func (c *Client) Exchange(ctx context.Context, cfg appidentity.OAuth2Config, code, codeVerifier string) (identity.VerifiedClaims, []identity.Address, error) {
	oc := configOf(cfg)
	token, err := oc.Exchange(context.WithValue(ctx, oauth2.HTTPClient, c.http), code, oauth2.VerifierOption(codeVerifier))
	if err != nil {
		return identity.VerifiedClaims{}, nil, fmt.Errorf("exchanging the code: %w", withoutBody(err))
	}
	authorization := token.Type() + " " + token.AccessToken
	if cfg.Preset == identity.PresetYandex {
		// Yandex ID calls the token a bearer one and takes it under a scheme of
		// its own.
		authorization = "OAuth " + token.AccessToken
	}
	var info map[string]any
	if _, err = c.get(ctx, cfg.UserInfoURL, authorization, &info); err != nil {
		return identity.VerifiedClaims{}, nil, fmt.Errorf("reading the user info: %w", err)
	}
	claims, err := readClaims(info, cfg.Claims)
	if err != nil {
		return identity.VerifiedClaims{}, nil, err
	}
	switch cfg.Preset {
	case identity.PresetGitHub:
		return c.gitHubAccount(ctx, cfg.UserInfoURL, authorization, claims)
	case identity.PresetYandex:
		account, addresses := yandexAccount(info, claims)
		return account, addresses, nil
	}
	return claims, nil, nil
}

// withoutBody returns err without the body of a refusal that names no OAuth2
// error: it ends in the log, and a token address may answer anything, up to a
// megabyte of it.
func withoutBody(err error) error {
	var refused *oauth2.RetrieveError
	if errors.As(err, &refused) && refused.ErrorCode == "" && refused.Response != nil {
		return fmt.Errorf("the token address answered %s", refused.Response.Status)
	}
	return err
}

// get reads into out the one JSON value address answers to authorization, and
// returns the answer's header.
func (c *Client) get(ctx context.Context, address, authorization string, out any) (http.Header, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, http.NoBody)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", authorization)
	// GitHub refuses a request that does not say who makes it.
	req.Header.Set("User-Agent", "Flagnetic-Sign-In")
	res, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("the address answered %s", res.Status)
	}
	// Numbers are kept as written: a numeric subject may exceed what a float
	// holds exactly, and two people must never round to one.
	dec := json.NewDecoder(res.Body)
	dec.UseNumber()
	if err = dec.Decode(out); err != nil {
		return nil, fmt.Errorf("the answer is not the JSON expected: %w", err)
	}
	if _, err = dec.Token(); !errors.Is(err, io.EOF) {
		return nil, errors.New("the answer goes on after its JSON value")
	}
	return res.Header, nil
}

// wholeNumber is a JSON number written as an integer. One written otherwise
// (1.0, 1e3) could be spelt another way at the next sign-in, so it identifies
// nobody.
var wholeNumber = regexp.MustCompile(`^-?[0-9]+$`)

// readClaims reads what c names of info, an error when it holds no subject. A
// verification counts only as the JSON boolean true: a string, a number or a
// missing field does not vouch for the address, nor does a field that speaks
// of another one. The groups count only as a
// list of strings; anything else leaves HasGroups false.
func readClaims(info map[string]any, c identity.Claims) (identity.VerifiedClaims, error) {
	var out identity.VerifiedClaims
	switch subject := info[c.Subject].(type) {
	case string:
		out.Subject = subject
	case json.Number:
		if wholeNumber.MatchString(subject.String()) {
			out.Subject = subject.String()
		}
	}
	if out.Subject == "" {
		return identity.VerifiedClaims{}, fmt.Errorf("the user info holds no subject: %q is not a string or a whole number", c.Subject)
	}
	out.Email, _ = info[c.Email].(string)
	verified, _ := info[c.EmailVerified].(bool)
	out.EmailVerified = verified && out.Email != "" && c.VerifiesEmail()
	out.Name, _ = info[c.Name].(string)
	out.Groups, out.HasGroups = identity.ParseGroupsClaim(info[c.Groups])
	return out, nil
}

// Probe returns the HTTP status address answers with. A redirect is an answer
// and is not followed: an authorization address sends a browser on to a login
// page, which may be on a host nobody named.
func (c *Client) Probe(ctx context.Context, address string) (int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, http.NoBody)
	if err != nil {
		return 0, err
	}
	res, err := c.probe.Do(req)
	if err != nil {
		return 0, err
	}
	_ = res.Body.Close()
	return res.StatusCode, nil
}
