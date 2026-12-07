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
func NewClient() *Client {
	probe := *idphttp.NewClient()
	probe.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &Client{http: idphttp.NewClient(), probe: &probe}
}

func configOf(cfg appidentity.OAuth2Config) oauth2.Config {
	return oauth2.Config{
		ClientID: cfg.ClientID, ClientSecret: cfg.ClientSecret.Reveal(), RedirectURL: cfg.RedirectURL, Scopes: cfg.Scopes,
		Endpoint: oauth2.Endpoint{AuthURL: cfg.AuthorizationURL, TokenURL: cfg.TokenURL},
	}
}

// AuthorizationURL returns where a browser is sent to authenticate: the
// authorization code flow with the state and a PKCE S256 challenge of
// codeVerifier.
func (c *Client) AuthorizationURL(cfg appidentity.OAuth2Config, state, codeVerifier string) string {
	params := []oauth2.AuthCodeOption{oauth2.S256ChallengeOption(codeVerifier)}
	if cfg.Prompt != "" {
		params = append(params, oauth2.SetAuthURLParam("prompt", cfg.Prompt))
	}
	oc := configOf(cfg)
	return oc.AuthCodeURL(state, params...)
}

// Exchange trades code for an access token and asks the user-info address
// whom it belongs to. What it answers is trusted as the provider's word: it
// was fetched from the address an instance admin named, with a token issued
// to this client for this attempt's code.
func (c *Client) Exchange(ctx context.Context, cfg appidentity.OAuth2Config, code, codeVerifier string) (identity.VerifiedClaims, error) {
	oc := configOf(cfg)
	token, err := oc.Exchange(context.WithValue(ctx, oauth2.HTTPClient, c.http), code, oauth2.VerifierOption(codeVerifier))
	if err != nil {
		return identity.VerifiedClaims{}, fmt.Errorf("exchanging the code: %w", withoutBody(err))
	}
	info, err := c.userInfo(ctx, cfg.UserInfoURL, token)
	if err != nil {
		return identity.VerifiedClaims{}, fmt.Errorf("reading the user info: %w", err)
	}
	return readClaims(info, cfg.Claims)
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

func (c *Client) userInfo(ctx context.Context, address string, token *oauth2.Token) (map[string]any, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, http.NoBody)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	token.SetAuthHeader(req)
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
	var info map[string]any
	if err = dec.Decode(&info); err != nil {
		return nil, fmt.Errorf("the answer is not a JSON object: %w", err)
	}
	if _, err = dec.Token(); !errors.Is(err, io.EOF) {
		return nil, errors.New("the answer goes on after its JSON object")
	}
	return info, nil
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
