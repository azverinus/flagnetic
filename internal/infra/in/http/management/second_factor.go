package management

import (
	"context"
	"errors"
	"net/http"
	"time"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	flaghttp "github.com/azverinus/flagnetic/internal/infra/in/http"
)

const (
	// PendingCookie is the name of the cookie that binds a pending sign-in to
	// the browser the password was given in where cookies cannot be Secure, as
	// SessionCookie is the session's there.
	PendingCookie = "flagnetic_pending"
	// SecurePendingCookie is its name wherever cookies are Secure.
	SecurePendingCookie = "__Host-flagnetic_pending"
)

func pendingCookieName(secure bool) string {
	if secure {
		return SecurePendingCookie
	}
	return PendingCookie
}

// pendingCookieOf returns the value of the pending sign-in's cookie r carries,
// "" for none; secure says whether cookies set to r are Secure.
func pendingCookieOf(r *http.Request, secure bool) string {
	c, err := r.Cookie(pendingCookieName(secure))
	if err != nil {
		return ""
	}
	return c.Value
}

// refusalWithCookie is a refusal that sets a cookie in the browser it is
// answered to.
type refusalWithCookie struct {
	error
	cookie string
}

// Unwrap returns the refusal itself, which is what the answer says.
func (e refusalWithCookie) Unwrap() error { return e.error }

// setRefusalCookie sets the cookie err carries, if any.
func setRefusalCookie(w http.ResponseWriter, err error) {
	var refusal refusalWithCookie
	if errors.As(err, &refusal) {
		w.Header().Add("Set-Cookie", refusal.cookie)
	}
}

// refusePending answers that the password was right and a passkey is still
// owed, and binds the pending sign-in p to the browser. Only the console's own
// pages finish one, so no other site's request carries the cookie.
func refusePending(ctx context.Context, p appaccess.PendingSignInBegun) error {
	secure := browserOf(ctx).secureCookies
	cookie := http.Cookie{ //nolint:gosec // Secure is decided per request, as for the session cookie
		Name: pendingCookieName(secure), Value: p.Cookie.Reveal(), Path: "/", MaxAge: int(p.Lifetime / time.Second),
		HttpOnly: true, Secure: secure, SameSite: http.SameSiteStrictMode,
	}
	return refusalWithCookie{error: p.Refusal(), cookie: cookie.String()}
}

// BeginSecondFactor answers the options to confirm the browser's pending
// sign-in with, and binds them to the browser.
func (a *api) BeginSecondFactor(ctx context.Context, _ BeginSecondFactorRequestObject) (BeginSecondFactorResponseObject, error) {
	c, err := a.h.BeginSecondFactor.Handle(ctx, browserOf(ctx).pending)
	if err != nil {
		return nil, err
	}
	return BeginSecondFactor200JSONResponse{
		Body: c.Options, Headers: BeginSecondFactor200ResponseHeaders{SetCookie: ceremonyCookie(ctx, c)},
	}, nil
}

// ConfirmSecondFactor opens the session the browser's pending sign-in waited
// for, confirmed by a passkey, and sets its cookie.
func (a *api) ConfirmSecondFactor(ctx context.Context, req ConfirmSecondFactorRequestObject) (ConfirmSecondFactorResponseObject, error) {
	b := browserOf(ctx)
	res, err := a.h.ConfirmSecondFactor.Handle(ctx, appaccess.ConfirmSecondFactorCommand{
		Pending: b.pending, Cookie: b.ceremony, Credential: req.Body.Credential,
		ClientIP: flaghttp.ClientOf(ctx).IP, UserAgent: b.userAgent, RequestID: flaghttp.RequestIDOf(ctx),
	})
	if err != nil {
		return nil, err
	}
	me := a.meAfterWrite(ctx, res.Caller)
	cookie := sessionCookie(ctx, res.Cookie.Reveal())
	return ConfirmSecondFactor200JSONResponse{Body: me, Headers: ConfirmSecondFactor200ResponseHeaders{SetCookie: &cookie}}, nil
}

// BeginPasskeyEnrolment answers the options to create the passkey the
// browser's pending sign-in requires, and binds them to the browser.
func (a *api) BeginPasskeyEnrolment(ctx context.Context, _ BeginPasskeyEnrolmentRequestObject) (BeginPasskeyEnrolmentResponseObject, error) {
	c, err := a.h.BeginPasskeyEnrolment.Handle(ctx, browserOf(ctx).pending)
	if err != nil {
		return nil, err
	}
	return BeginPasskeyEnrolment200JSONResponse{
		Body: c.Options, Headers: BeginPasskeyEnrolment200ResponseHeaders{SetCookie: ceremonyCookie(ctx, c)},
	}, nil
}

// EnrolPasskey registers the passkey the browser's pending sign-in requires,
// opens the session and sets its cookie.
func (a *api) EnrolPasskey(ctx context.Context, req EnrolPasskeyRequestObject) (EnrolPasskeyResponseObject, error) {
	b := browserOf(ctx)
	res, err := a.h.EnrolPasskey.Handle(ctx, appaccess.EnrolPasskeyCommand{
		Pending: b.pending, Cookie: b.ceremony, Credential: req.Body.Credential, Name: req.Body.Name,
		ClientIP: flaghttp.ClientOf(ctx).IP, UserAgent: b.userAgent, RequestID: flaghttp.RequestIDOf(ctx),
	})
	if err != nil {
		return nil, err
	}
	me := a.meAfterWrite(ctx, res.Caller)
	cookie := sessionCookie(ctx, res.Cookie.Reveal())
	return EnrolPasskey200JSONResponse{Body: me, Headers: EnrolPasskey200ResponseHeaders{SetCookie: &cookie}}, nil
}
