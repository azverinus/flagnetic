package testkit

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/azverinus/flagnetic/internal/domain/identity"
)

// FakeOAuth2 is an in-process identity provider that speaks plain OAuth2: an
// authorization address, a token address and a user-info address, with no
// discovery document and no ID token. It holds a client to the protocol: the
// client's credentials, a code used once and for the redirect URI it was
// issued to, the PKCE verifier of the code's challenge, and an access token it
// issued. Started as GitHub or Yandex ID, it has that provider's shape, and
// answers for its addresses on a server WithFakeOAuth2 and to a browser whose
// VisitOptions name it.
type FakeOAuth2 struct {
	// URL is the address the provider listens at, plain http on a loopback
	// address.
	URL string
	// AuthorizationURL, TokenURL and UserInfoURL are the three addresses it is
	// known by: under URL, or GitHub's or Yandex ID's own.
	AuthorizationURL, TokenURL, UserInfoURL string
	// ClientID and ClientSecret are the only credentials it accepts.
	ClientID, ClientSecret string

	shape oauth2Shape

	mu sync.Mutex
	// person and lists are whom the next authorization is of, and codes and
	// tokens whom each code and access token is.
	person map[string]any
	lists  map[string][]any
	codes  map[string]oauth2Code
	tokens map[string]oauth2Account
	deny   string
	// tokenAnswer, when set, answers for the next code, and answers the next
	// request to a path, in place of the provider.
	tokenAnswer http.HandlerFunc
	answers     map[string]http.HandlerFunc
	pageSize    int
	authorized  url.Values
}

// oauth2Shape is how an OAuth2 provider differs from another.
type oauth2Shape struct {
	authorizationURL, tokenURL, userInfoURL string
	// scheme is what the access token is presented under.
	scheme string
	// defaults are the user-info fields of a person a test does not name.
	defaults map[string]any
	// github has the token address take the client's credentials in the body
	// alone and answer a form, its errors with status 200 too, and the API
	// refuse a request that names no client.
	github bool
}

// oauth2Account is what the provider answers of a person: the user info, and
// the lists it answers at other paths.
type oauth2Account struct {
	info  map[string]any
	lists map[string][]any
}

type oauth2Code struct {
	challenge, redirect string
	account             oauth2Account
	// answer, when set, answers every attempt to trade the code.
	answer http.HandlerFunc
}

// The paths of GitHub's lists of what a person has.
const (
	GitHubEmails        = "/user/emails"
	GitHubOrganizations = "/user/orgs"
	GitHubTeams         = "/user/teams"
)

// StartFakeOAuth2 starts a provider of no known shape, which ends with the
// test. Its person is by default the numeric id 1001, the email
// "ada@example.com", email_verified true and the name "Ada Lovelace".
func StartFakeOAuth2(t testing.TB) *FakeOAuth2 {
	t.Helper()
	return startFakeOAuth2(t, oauth2Shape{
		authorizationURL: "/authorize", tokenURL: "/token", userInfoURL: "/user", scheme: "Bearer",
		defaults: map[string]any{"id": 1001, "email": "ada@example.com", "email_verified": true, "name": "Ada Lovelace"},
	})
}

// StartFakeGitHub starts a provider of GitHub's shape, which ends with the
// test. NextGitHubAccount says whose account it answers of.
func StartFakeGitHub(t testing.TB) *FakeOAuth2 {
	t.Helper()
	return startFakeOAuth2(t, oauth2Shape{ //nolint:gosec // public addresses, not a credential
		authorizationURL: "https://github.com/login/oauth/authorize", tokenURL: "https://github.com/login/oauth/access_token",
		userInfoURL: "https://api.github.com/user", scheme: "Bearer", github: true,
		defaults: map[string]any{"id": 1001, "login": "ada", "name": "Ada Lovelace", "email": nil},
	})
}

// StartFakeYandex starts a provider of Yandex ID's shape, which ends with the
// test. Its person is by default the id "1001" named "Ada Lovelace" with no
// address; NextPerson gives them a default_email and emails.
func StartFakeYandex(t testing.TB) *FakeOAuth2 {
	t.Helper()
	return startFakeOAuth2(t, oauth2Shape{ //nolint:gosec // public addresses, not a credential
		authorizationURL: "https://oauth.yandex.ru/authorize", tokenURL: "https://oauth.yandex.ru/token",
		userInfoURL: "https://login.yandex.ru/info", scheme: "OAuth",
		defaults: map[string]any{"id": "1001", "login": "ada", "client_id": "oauth2-client", "real_name": "Ada Lovelace", "psuid": "1.AAAA"},
	})
}

func startFakeOAuth2(t testing.TB, shape oauth2Shape) *FakeOAuth2 {
	t.Helper()
	f := &FakeOAuth2{
		ClientID: "oauth2-client", ClientSecret: "client-secret-" + rand.Text(), shape: shape,
		codes: map[string]oauth2Code{}, tokens: map[string]oauth2Account{}, answers: map[string]http.HandlerFunc{}, pageSize: 100,
	}
	RecordSecret(f.ClientSecret)
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+pathOf(shape.authorizationURL), f.authorize)
	mux.HandleFunc("POST "+pathOf(shape.tokenURL), f.token)
	mux.HandleFunc("GET "+pathOf(shape.userInfoURL), f.userInfo)
	if shape.github {
		for _, path := range []string{GitHubEmails, GitHubOrganizations, GitHubTeams} {
			mux.HandleFunc("GET "+path, f.userInfo)
		}
	}
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	f.URL = srv.URL
	f.AuthorizationURL, f.TokenURL, f.UserInfoURL = shape.authorizationURL, shape.tokenURL, shape.userInfoURL
	if !f.fixed() {
		f.AuthorizationURL, f.TokenURL, f.UserInfoURL = f.URL+f.AuthorizationURL, f.URL+f.TokenURL, f.URL+f.UserInfoURL
	}
	return f
}

// pathOf returns the path of address, a constant of this file.
func pathOf(address string) string {
	u, err := url.Parse(address)
	if err != nil {
		panic(err)
	}
	return u.Path
}

// fixed reports whether the provider is known by addresses it does not listen
// at.
func (f *FakeOAuth2) fixed() bool { return strings.HasPrefix(f.shape.userInfoURL, "https://") }

// local returns where the provider listens for u, u itself when it is none of
// the hosts the provider answers for.
func (f *FakeOAuth2) local(u *url.URL) *url.URL {
	if f == nil || !f.fixed() {
		return u
	}
	for _, address := range []string{f.AuthorizationURL, f.TokenURL, f.UserInfoURL} {
		known, _ := url.Parse(address)
		if u.Scheme == known.Scheme && u.Host == known.Host {
			moved := *u
			moved.Scheme, moved.Host = "http", strings.TrimPrefix(f.URL, "http://")
			return &moved
		}
	}
	return u
}

// answeredByFake carries the requests for the addresses idp is known by to
// idp, and refuses any other that would leave the machine: a test never talks
// to GitHub or Yandex, least of all with a token.
type answeredByFake struct{ idp *FakeOAuth2 }

func (a answeredByFake) RoundTrip(req *http.Request) (*http.Response, error) {
	to := a.idp.local(req.URL)
	if !identity.IsLoopbackHost(to.Hostname()) {
		return nil, fmt.Errorf("the test asked for %s, which the fake provider does not answer for", req.URL.Host)
	}
	req = req.Clone(req.Context())
	req.URL, req.Host = to, to.Host
	return http.DefaultTransport.RoundTrip(req)
}

// NextPerson sets the user-info fields of the person the next authorization is
// of, over the provider's defaults. A nil value removes the default field.
func (f *FakeOAuth2) NextPerson(fields map[string]any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.person, f.lists = fields, nil
}

// GitHubEmail is an address of a GitHub account.
type GitHubEmail struct {
	Email    string `json:"email"`
	Primary  bool   `json:"primary"`
	Verified bool   `json:"verified"`
}

// GitHubAccount is a person's account at GitHub.
type GitHubAccount struct {
	ID     int64
	Emails []GitHubEmail
	// Organizations are the logins of the organizations the person is in.
	Organizations []string
	// Teams are the teams they are in, each as organization/team.
	Teams []string
}

// NextGitHubAccount sets whose account at GitHub the next authorization is of.
func (f *FakeOAuth2) NextGitHubAccount(a GitHubAccount) {
	lists := map[string][]any{GitHubEmails: {}, GitHubOrganizations: {}, GitHubTeams: {}}
	for _, e := range a.Emails {
		lists[GitHubEmails] = append(lists[GitHubEmails], e)
	}
	for i, login := range a.Organizations {
		lists[GitHubOrganizations] = append(lists[GitHubOrganizations], map[string]any{"id": i + 1, "login": login})
	}
	for i, team := range a.Teams {
		org, slug, _ := strings.Cut(team, "/")
		lists[GitHubTeams] = append(lists[GitHubTeams], map[string]any{
			"id": i + 1, "name": strings.ToUpper(slug), "slug": slug, "organization": map[string]any{"login": org},
		})
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	f.person, f.lists = map[string]any{"id": a.ID}, lists
}

// ServePagesOf has the lists answer at most size items at a time, however many
// are asked for.
func (f *FakeOAuth2) ServePagesOf(size int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.pageSize = size
}

// DenyNext makes the next authorization end with the error code.
func (f *FakeOAuth2) DenyNext(code string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.deny = code
}

// AnswerNextToken has answer take every request to the token address that
// trades the next code issued: a client may present its credentials one way
// and, refused, try again another way.
func (f *FakeOAuth2) AnswerNextToken(answer http.HandlerFunc) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.tokenAnswer = answer
}

// AnswerNextUserInfo has answer take the next request to the user-info
// address.
func (f *FakeOAuth2) AnswerNextUserInfo(answer http.HandlerFunc) {
	f.AnswerNextList(pathOf(f.shape.userInfoURL), answer)
}

// AnswerNextList has answer take the next request to path, one of GitHub's
// lists.
func (f *FakeOAuth2) AnswerNextList(path string, answer http.HandlerFunc) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.answers[path] = answer
}

// Authorized returns the query the last browser was sent to the authorization
// address with.
func (f *FakeOAuth2) Authorized() url.Values {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.authorized
}

// authorize sends the browser straight back with a code, as an identity
// provider does for a person already signed in who approved the client before.
func (f *FakeOAuth2) authorize(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	back, err := url.Parse(q.Get("redirect_uri"))
	if err != nil || q.Get("client_id") != f.ClientID || q.Get("response_type") != "code" || q.Get("code_challenge_method") != "S256" ||
		back.User != nil || !strings.HasPrefix(back.Path, "/sso/") || !strings.HasSuffix(back.Path, "/callback") {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	origin := back.Scheme + "://" + back.Host
	if _, ok := forgedRedirect(origin, back.Path, ""); !ok {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	out := url.Values{"state": {q.Get("state")}}
	f.mu.Lock()
	deny, account := f.deny, oauth2Account{info: maps.Clone(f.shape.defaults), lists: f.lists}
	maps.Copy(account.info, f.person)
	maps.DeleteFunc(account.info, func(_ string, v any) bool { return v == nil })
	f.deny, f.person, f.lists, f.authorized = "", nil, nil, q
	if deny != "" {
		out.Set("error", deny)
	} else {
		code := rand.Text()
		f.codes[code] = oauth2Code{challenge: q.Get("code_challenge"), redirect: q.Get("redirect_uri"), account: account, answer: f.tokenAnswer}
		f.tokenAnswer = nil
		out.Set("code", code)
	}
	f.mu.Unlock()
	target, _ := forgedRedirect(origin, back.EscapedPath(), out.Encode())
	http.Redirect(w, r, target, http.StatusFound)
}

func (f *FakeOAuth2) token(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	answer := f.codes[r.PostFormValue("code")].answer
	f.mu.Unlock()
	if answer != nil {
		answer(w, r)
		return
	}
	id, secret, ok := r.BasicAuth()
	if !ok || f.shape.github {
		id, secret = r.PostFormValue("client_id"), r.PostFormValue("client_secret")
	}
	if mustUnescape(id) != f.ClientID || mustUnescape(secret) != f.ClientSecret {
		f.answerToken(w, http.StatusUnauthorized, url.Values{"error": {"invalid_client"}})
		return
	}
	sum := sha256.Sum256([]byte(r.PostFormValue("code_verifier")))
	f.mu.Lock()
	defer f.mu.Unlock()
	issued, known := f.codes[r.PostFormValue("code")]
	delete(f.codes, r.PostFormValue("code"))
	if !known || r.PostFormValue("grant_type") != "authorization_code" || issued.redirect != r.PostFormValue("redirect_uri") ||
		base64.RawURLEncoding.EncodeToString(sum[:]) != issued.challenge {
		f.answerToken(w, http.StatusBadRequest, url.Values{"error": {"invalid_grant"}})
		return
	}
	access := "access-" + rand.Text()
	RecordSecret(access)
	f.tokens[access] = issued.account
	f.answerToken(w, http.StatusOK, url.Values{"access_token": {access}, "token_type": {"bearer"}})
}

// answerToken answers fields as the token address of the provider's shape
// does.
func (f *FakeOAuth2) answerToken(w http.ResponseWriter, status int, fields url.Values) {
	if f.shape.github {
		w.Header().Set("Content-Type", "application/x-www-form-urlencoded; charset=utf-8")
		_, _ = io.WriteString(w, fields.Encode())
		return
	}
	body := map[string]any{}
	if status == http.StatusOK {
		body["expires_in"] = 3600
	}
	for name := range fields {
		body[name] = fields.Get(name)
	}
	writeOAuth2(w, status, body)
}

// userInfo answers what the account the access token is of has at the path.
func (f *FakeOAuth2) userInfo(w http.ResponseWriter, r *http.Request) {
	access, _ := strings.CutPrefix(r.Header.Get("Authorization"), f.shape.scheme+" ")
	f.mu.Lock()
	answer, account, size := f.answers[r.URL.Path], f.tokens[access], f.pageSize
	delete(f.answers, r.URL.Path)
	f.mu.Unlock()
	switch list, listed := account.lists[r.URL.Path]; {
	case account.info == nil:
		writeOAuth2(w, http.StatusUnauthorized, map[string]any{"error": "invalid_token"})
	case f.shape.github && r.UserAgent() == "":
		writeOAuth2(w, http.StatusForbidden, map[string]any{"message": "Request forbidden by administrative rules."})
	case answer != nil:
		answer(w, r)
	case listed:
		f.writePage(w, r, list, size)
	case r.URL.Path == pathOf(f.shape.userInfoURL):
		writeOAuth2(w, http.StatusOK, account.info)
	default:
		writeOAuth2(w, http.StatusOK, []any{})
	}
}

// writePage answers the page of list r asks for, naming the next one in a Link
// header as GitHub does.
func (f *FakeOAuth2) writePage(w http.ResponseWriter, r *http.Request, list []any, size int) {
	q := r.URL.Query()
	asked, err := strconv.Atoi(q.Get("per_page"))
	if err != nil {
		asked = 30
	}
	number, err := strconv.Atoi(q.Get("page"))
	if err != nil {
		number = 1
	}
	pages := slices.Collect(slices.Chunk(list, min(asked, size)))
	if number < len(pages) {
		at := func(page int) string {
			q.Set("page", strconv.Itoa(page))
			return strings.TrimSuffix(f.UserInfoURL, "/user") + r.URL.Path + "?" + q.Encode()
		}
		w.Header().Set("Link", fmt.Sprintf(`<%s>; rel="first", <%s>; rel="next", <%s>; rel="last"`, at(1), at(number+1), at(len(pages))))
	}
	page := []any{}
	if number <= len(pages) {
		page = pages[number-1]
	}
	writeOAuth2(w, http.StatusOK, page)
}

func writeOAuth2(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

// OAuth2Answer answers a request with status and body, verbatim.
func OAuth2Answer(status int, contentType, body string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", contentType)
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}
}
