// Package sso is the browser edge of single sign-on: the addresses a browser
// is sent through to sign in at an auth provider, outside the management
// API because every step is a navigation, not a call. A failure never
// answers a JSON body to a navigation: it redirects with a code, to the
// sign-in page or, for a member already signed in, to their settings. A test
// sign-in, failed or not, returns to the provider's page with its result.
package sso

import (
	"errors"
	"net/http"
	"net/netip"
	"net/url"
	"time"

	appidentity "github.com/azverinus/flagnetic/internal/app/identity"
	"github.com/azverinus/flagnetic/internal/domain/identity"
	flaghttp "github.com/azverinus/flagnetic/internal/infra/in/http"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
)

const (
	// secureCookie is the name of the attempt cookie wherever cookies are
	// Secure: the __Host- prefix makes a browser refuse one set by a sibling
	// subdomain or without Secure.
	secureCookie = "__Host-flagnetic_sso"
	// plainCookie is the name where cookies cannot be Secure, on localhost or
	// when an operator allowed insecure cookies for a trial, since a browser
	// refuses a __Host- cookie without Secure.
	plainCookie = "flagnetic_sso"
	// completePrefix starts the path of the address that completes an attempt;
	// it takes the place of a provider's slug, which therefore cannot be it.
	completePrefix = "complete"
	// maxACSBytes bounds the body of a SAML response posted to the ACS.
	maxACSBytes = 1 << 20
)

// Handlers are the use cases the edge calls.
type Handlers struct {
	Start    *appidentity.StartSignIn
	Callback *appidentity.CompleteCallback
	ACS      *appidentity.CompleteACS
	Metadata *appidentity.ServeMetadata
	Complete *appidentity.CompleteSignIn
}

// Options are how the edge treats browsers.
type Options struct {
	// SecureCookies reports whether cookies set to a request with this scheme
	// and host are Secure.
	SecureCookies func(scheme, host string) bool
	// SessionCookie returns the Set-Cookie value that carries a session
	// cookie's value.
	SessionCookie func(value string, secure bool) string
	// SessionCookieName returns the name of the session cookie, which a link,
	// a re-authentication and a test are bound to; secure says whether cookies set to the request are Secure.
	SessionCookieName func(secure bool) string
	// Metrics counts sign-ins; nil counts none.
	Metrics *Metrics
	// Clock times the limit on the sign-ins one address starts; nil for the
	// system's.
	Clock clock.Clock
}

type edge struct {
	*flaghttp.Server
	h      Handlers
	o      Options
	starts *startThrottle
}

// Mount serves the single sign-on addresses on s:
//
//	GET /sso/{provider}/start?return_to=   sends the browser to the provider
//	GET /sso/{provider}/callback           takes an OIDC provider's answer
//	POST /sso/{provider}/acs               takes a SAML provider's answer
//	GET /sso/{provider}/metadata           serves the instance's SAML metadata
//	GET /sso/complete/{attempt}            completes the sign-in in the browser that started it
//
// With intent=reauthenticate, start has the member signed in prove again who
// they are instead of signing in.
func Mount(s *flaghttp.Server, h Handlers, o Options) {
	e := &edge{Server: s, h: h, o: o, starts: newStartThrottle(o.Clock)}
	// One pattern serves them all: /sso/{provider}/start and
	// /sso/complete/{attempt} overlap on /sso/complete/start, which the router
	// cannot rank. The attempt in the address is a secret, never logged.
	s.Handle("GET /sso/{first}/{second}", http.HandlerFunc(e.route))
	// The identity provider's response arrives as a cross-site POST by design,
	// so no check of the request's origin can apply to it: what binds it is
	// the attempt it answers. It is a few kilobytes; a megabyte leaves room for
	// the groups of a person in a large directory.
	s.Handle("POST /sso/{provider}/acs", http.HandlerFunc(e.acs), flaghttp.MaxBodyBytes(maxACSBytes))
	s.SecretPath("/sso/" + completePrefix + "/{attempt}")
}

func (e *edge) route(w http.ResponseWriter, r *http.Request) {
	// A navigation carries a secret in its address or its query: it is not
	// cached, and its address is not sent on to the next page.
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	first, second := r.PathValue("first"), r.PathValue("second")
	switch {
	case first == completePrefix:
		e.complete(w, r, second)
	case second == "start":
		e.start(w, r, first)
	case second == "callback":
		e.callback(w, r, first)
	case second == "metadata":
		e.metadata(w, r, first)
	default:
		e.WriteError(w, r, notFound)
	}
}

var notFound = apperrors.NotFound("not_found", "no such address")

// secure reports whether the cookies set to r are Secure.
func (e *edge) secure(r *http.Request) bool {
	return e.o.SecureCookies(flaghttp.ClientOf(r.Context()).Scheme, r.Host)
}

func attemptCookieName(secure bool) string {
	if secure {
		return secureCookie
	}
	return plainCookie
}

// AttemptCookie returns the Set-Cookie value that binds a sign-in attempt to
// the browser it is sent to, carrying value for lifetime. secure says
// whether cookies set to the request are Secure.
func AttemptCookie(value string, lifetime time.Duration, secure bool) string {
	c := &http.Cookie{ //nolint:gosec // Secure is decided per request, as for the session cookie
		Name: attemptCookieName(secure), Value: value, Path: "/", MaxAge: int(lifetime / time.Second),
		HttpOnly: true, Secure: secure, SameSite: http.SameSiteLaxMode,
	}
	return c.String()
}

// sessionCookie returns the value of the session cookie r carries, "" for
// none; secure says whether cookies set to r are Secure.
func (e *edge) sessionCookie(r *http.Request, secure bool) string {
	c, err := r.Cookie(e.o.SessionCookieName(secure))
	if err != nil {
		return ""
	}
	return c.Value
}

func (e *edge) start(w http.ResponseWriter, r *http.Request, slug string) {
	if err := e.starts.allow(clientIP(r)); err != nil {
		e.WriteError(w, r, err)
		return
	}
	secure, q := e.secure(r), r.URL.Query()
	res, err := e.h.Start.Handle(r.Context(), appidentity.StartCommand{
		Slug: slug, ReturnTo: q.Get("return_to"), Intent: identity.Intent(q.Get("intent")), SessionCookie: e.sessionCookie(r, secure),
	})
	if err != nil {
		e.refuse(w, r, err)
		return
	}
	w.Header().Add("Set-Cookie", AttemptCookie(res.Cookie.Reveal(), res.Lifetime, secure))
	http.Redirect(w, r, res.RedirectURL, http.StatusFound)
}

func (e *edge) callback(w http.ResponseWriter, r *http.Request, slug string) {
	q := r.URL.Query()
	token, err := e.h.Callback.Handle(r.Context(), appidentity.CallbackCommand{
		Slug: slug, State: q.Get("state"), Code: q.Get("code"), IDPError: q.Get("error"),
	})
	if err != nil {
		e.refuse(w, r, err)
		return
	}
	http.Redirect(w, r, "/sso/"+completePrefix+"/"+url.PathEscape(token), http.StatusSeeOther)
}

func (e *edge) acs(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if err := r.ParseForm(); err != nil {
		e.refuse(w, r, &appidentity.SignInFailure{Code: appidentity.CodeSSOFailed, Cause: err})
		return
	}
	token, err := e.h.ACS.Handle(r.Context(), appidentity.ACSCommand{
		Slug: r.PathValue("provider"), RelayState: r.PostForm.Get("RelayState"), Response: r.PostForm.Get("SAMLResponse"),
	})
	if err != nil {
		e.refuse(w, r, err)
		return
	}
	http.Redirect(w, r, "/sso/"+completePrefix+"/"+url.PathEscape(token), http.StatusSeeOther)
}

func (e *edge) metadata(w http.ResponseWriter, r *http.Request, slug string) {
	doc, err := e.h.Metadata.Handle(r.Context(), slug)
	if err != nil {
		if !apperrors.IsKind(err, apperrors.KindNotFound) && !flaghttp.CanceledByClient(r, err) {
			e.Logger().ErrorContext(r.Context(), "serving SAML metadata", "provider", slug, "error", err)
		}
		e.WriteError(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/samlmetadata+xml")
	_, _ = w.Write(doc) //nolint:gosec // generated XML, served as metadata and not as a page
}

func (e *edge) complete(w http.ResponseWriter, r *http.Request, token string) {
	secure := e.secure(r)
	name := attemptCookieName(secure)
	var cookie string
	if c, err := r.Cookie(name); err == nil {
		cookie = c.Value
	}
	// The attempt ends here whatever the outcome: its cookie is of no use
	// after.
	http.SetCookie(w, &http.Cookie{ //nolint:gosec // clears the cookie, with the attributes it was set with
		Name: name, Path: "/", MaxAge: -1, HttpOnly: true, Secure: secure, SameSite: http.SameSiteLaxMode,
	})
	res, err := e.h.Complete.Handle(r.Context(), appidentity.CompleteCommand{
		Token: token, Cookie: cookie, SessionCookie: e.sessionCookie(r, secure), ClientIP: clientIP(r), UserAgent: r.UserAgent(),
		RequestID: flaghttp.RequestIDOf(r.Context()),
	})
	if err != nil {
		e.refuse(w, r, err)
		return
	}
	switch {
	case res.Tested:
		// A test signs nobody in: counting it would show in the metrics a
		// sign-in no member made.
	case res.Linked:
		e.o.Metrics.count(string(res.Kind), "linked")
	case res.Reauthenticated:
		e.o.Metrics.count(string(res.Kind), "reauthenticated")
	default:
		e.o.Metrics.count(string(res.Kind), "succeeded")
		w.Header().Add("Set-Cookie", e.o.SessionCookie(res.Cookie.Reveal(), secure))
	}
	http.Redirect(w, r, res.ReturnTo, http.StatusSeeOther)
}

func clientIP(r *http.Request) netip.Addr { return flaghttp.ClientOf(r.Context()).IP }

// refuse ends a navigation that failed. An unknown or disabled provider is
// 404, as is any address that is not one; every other failure sends the
// browser back with the code that says why, and logs the cause for the
// operator.
func (e *edge) refuse(w http.ResponseWriter, r *http.Request, err error) {
	var failure *appidentity.SignInFailure
	switch {
	case flaghttp.CanceledByClient(r, err):
		// The browser went away: nobody is left to redirect, and it is no
		// failure to count or to log as one.
		e.Logger().DebugContext(r.Context(), "request canceled by the client", "error", err)
	case errors.As(err, &failure) && failure.TestPage != "":
		// Nor is a test that fails a sign-in somebody could not make.
		e.Logger().WarnContext(r.Context(), "test sign-in failed", "code", failure.Code, "error", err)
		http.Redirect(w, r, failure.TestPage, http.StatusSeeOther)
	case errors.As(err, &failure):
		e.o.Metrics.count(string(failure.Kind), string(failure.Code))
		e.Logger().WarnContext(r.Context(), "single sign-on failed", "code", failure.Code, "error", err)
		redirectWithError(w, r, failure)
	case apperrors.IsKind(err, apperrors.KindNotFound):
		e.WriteError(w, r, err)
	default:
		e.o.Metrics.count("", string(appidentity.CodeSSOFailed))
		e.Logger().ErrorContext(r.Context(), "single sign-on failed", "error", err)
		redirectWithError(w, r, &appidentity.SignInFailure{Code: appidentity.CodeSSOFailed})
	}
}

// redirectWithError sends the browser back to the page it started from, with
// the code: the settings for a link or a re-authentication, whose member is
// signed in already, the sign-in page otherwise. The provider the failure
// names goes along as provider: the one to sign in through instead, for
// sso_required, or the one that refused, for group_not_allowed. So does the
// address email_not_allowed refused, as email.
func redirectWithError(w http.ResponseWriter, r *http.Request, failure *appidentity.SignInFailure) {
	page := "/sign-in"
	if failure.Intent == identity.IntentLink || failure.Intent == identity.IntentReauthenticate {
		page = identity.DefaultLinkReturnTo
	}
	q := url.Values{"error": {string(failure.Code)}}
	if failure.Provider != "" {
		q.Set("provider", failure.Provider)
	}
	if failure.Email != "" {
		q.Set("email", failure.Email)
	}
	http.Redirect(w, r, page+"?"+q.Encode(), http.StatusSeeOther)
}
