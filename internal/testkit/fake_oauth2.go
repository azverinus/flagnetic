package testkit

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
)

// FakeOAuth2 is an in-process identity provider that speaks plain OAuth2: an
// authorization address, a token address and a user-info address, with no
// discovery document and no ID token. It holds a client to the protocol: the
// client's credentials, a code used once and for the redirect URI it was
// issued to, the PKCE verifier of the code's challenge, and an access token it
// issued.
type FakeOAuth2 struct {
	// URL is the provider's address, plain http on a loopback address.
	URL string
	// AuthorizationURL, TokenURL and UserInfoURL are its three addresses.
	AuthorizationURL, TokenURL, UserInfoURL string
	// ClientID and ClientSecret are the only credentials it accepts.
	ClientID, ClientSecret string

	mu sync.Mutex
	// person is whom the next authorization is of, and codes and tokens whom
	// each code and access token is.
	person map[string]any
	codes  map[string]oauth2Code
	tokens map[string]map[string]any
	deny   string
	// tokenAnswer, when set, answers for the next code, and userInfoAnswer the
	// next request, in place of the provider.
	tokenAnswer, userInfoAnswer http.HandlerFunc
	authorized                  url.Values
}

type oauth2Code struct {
	challenge, redirect string
	person              map[string]any
	// answer, when set, answers every attempt to trade the code.
	answer http.HandlerFunc
}

// StartFakeOAuth2 starts a provider that ends with the test.
func StartFakeOAuth2(t testing.TB) *FakeOAuth2 {
	t.Helper()
	f := &FakeOAuth2{
		ClientID: "oauth2-client", ClientSecret: "client-secret-" + rand.Text(),
		codes: map[string]oauth2Code{}, tokens: map[string]map[string]any{},
	}
	RecordSecret(f.ClientSecret)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /authorize", f.authorize)
	mux.HandleFunc("POST /token", f.token)
	mux.HandleFunc("GET /user", f.userInfo)
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	f.URL = srv.URL
	f.AuthorizationURL, f.TokenURL, f.UserInfoURL = f.URL+"/authorize", f.URL+"/token", f.URL+"/user"
	return f
}

// NextPerson sets the user-info fields of the person the next authorization is
// of, over the defaults: the numeric id 1001, the email "ada@example.com",
// email_verified true and the name "Ada Lovelace". A nil value removes the
// default field.
func (f *FakeOAuth2) NextPerson(fields map[string]any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.person = fields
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
	f.mu.Lock()
	defer f.mu.Unlock()
	f.userInfoAnswer = answer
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
	deny, person := f.deny, map[string]any{"id": 1001, "email": "ada@example.com", "email_verified": true, "name": "Ada Lovelace"}
	maps.Copy(person, f.person)
	maps.DeleteFunc(person, func(_ string, v any) bool { return v == nil })
	f.deny, f.person, f.authorized = "", nil, q
	if deny != "" {
		out.Set("error", deny)
	} else {
		code := rand.Text()
		f.codes[code] = oauth2Code{challenge: q.Get("code_challenge"), redirect: q.Get("redirect_uri"), person: person, answer: f.tokenAnswer}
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
	if !ok {
		id, secret = r.PostFormValue("client_id"), r.PostFormValue("client_secret")
	}
	if mustUnescape(id) != f.ClientID || mustUnescape(secret) != f.ClientSecret {
		writeOAuth2(w, http.StatusUnauthorized, map[string]any{"error": "invalid_client"})
		return
	}
	sum := sha256.Sum256([]byte(r.PostFormValue("code_verifier")))
	f.mu.Lock()
	defer f.mu.Unlock()
	issued, known := f.codes[r.PostFormValue("code")]
	delete(f.codes, r.PostFormValue("code"))
	if !known || r.PostFormValue("grant_type") != "authorization_code" || issued.redirect != r.PostFormValue("redirect_uri") ||
		base64.RawURLEncoding.EncodeToString(sum[:]) != issued.challenge {
		writeOAuth2(w, http.StatusBadRequest, map[string]any{"error": "invalid_grant"})
		return
	}
	access := "access-" + rand.Text()
	RecordSecret(access)
	f.tokens[access] = issued.person
	writeOAuth2(w, http.StatusOK, map[string]any{"access_token": access, "token_type": "bearer", "expires_in": 3600})
}

func (f *FakeOAuth2) userInfo(w http.ResponseWriter, r *http.Request) {
	access, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	f.mu.Lock()
	answer := f.userInfoAnswer
	f.userInfoAnswer = nil
	person, known := f.tokens[access]
	f.mu.Unlock()
	switch {
	case !known:
		writeOAuth2(w, http.StatusUnauthorized, map[string]any{"error": "invalid_token"})
	case answer != nil:
		answer(w, r)
	default:
		writeOAuth2(w, http.StatusOK, person)
	}
}

func writeOAuth2(w http.ResponseWriter, status int, body map[string]any) {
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
