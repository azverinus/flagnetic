package management

import (
	"context"
	"net/http"
	"time"

	openapi_types "github.com/oapi-codegen/runtime/types"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	"github.com/azverinus/flagnetic/internal/domain/access"
	flaghttp "github.com/azverinus/flagnetic/internal/infra/in/http"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

const (
	// CeremonyCookie is the name of the cookie that binds a ceremony to the
	// browser that began it where cookies cannot be Secure, as SessionCookie
	// is the session's there.
	CeremonyCookie = "flagnetic_webauthn"
	// SecureCeremonyCookie is its name wherever cookies are Secure.
	SecureCeremonyCookie = "__Host-flagnetic_webauthn"
)

func ceremonyCookieName(secure bool) string {
	if secure {
		return SecureCeremonyCookie
	}
	return CeremonyCookie
}

// ceremonyCookieOf returns the value of the ceremony cookie r carries, "" for
// none; secure says whether cookies set to r are Secure.
func ceremonyCookieOf(r *http.Request, secure bool) string {
	c, err := r.Cookie(ceremonyCookieName(secure))
	if err != nil {
		return ""
	}
	return c.Value
}

// ceremonyCookie returns the Set-Cookie value that binds the ceremony c to
// the browser it is sent to. Only the console's own pages finish one, so no
// other site's request carries it.
func ceremonyCookie(ctx context.Context, c appaccess.PasskeyCeremony) *string {
	secure := browserOf(ctx).secureCookies
	cookie := http.Cookie{ //nolint:gosec // Secure is decided per request, as for the session cookie
		Name: ceremonyCookieName(secure), Value: c.Cookie.Reveal(), Path: "/", MaxAge: int(c.Lifetime / time.Second),
		HttpOnly: true, Secure: secure, SameSite: http.SameSiteStrictMode,
	}
	v := cookie.String()
	return &v
}

// ListMyPasskeys answers the caller's passkeys.
func (a *api) ListMyPasskeys(ctx context.Context, _ ListMyPasskeysRequestObject) (ListMyPasskeysResponseObject, error) {
	passkeys, err := a.h.ListPasskeys.Handle(ctx, callerOf(ctx), access.MemberID{})
	if err != nil {
		return nil, err
	}
	return ListMyPasskeys200JSONResponse(passkeyList(passkeys)), nil
}

// BeginMyPasskeyRegistration answers the options to create a passkey of the
// caller with, and binds them to their browser.
func (a *api) BeginMyPasskeyRegistration(ctx context.Context, _ BeginMyPasskeyRegistrationRequestObject) (BeginMyPasskeyRegistrationResponseObject, error) {
	c, err := a.h.BeginPasskeyRegistration.Handle(ctx, callerOf(ctx))
	if err != nil {
		return nil, err
	}
	return BeginMyPasskeyRegistration200JSONResponse{
		Body: c.Options, Headers: BeginMyPasskeyRegistration200ResponseHeaders{SetCookie: ceremonyCookie(ctx, c)},
	}, nil
}

// RegisterMyPasskey registers the passkey the caller's browser created.
func (a *api) RegisterMyPasskey(ctx context.Context, req RegisterMyPasskeyRequestObject) (RegisterMyPasskeyResponseObject, error) {
	b := browserOf(ctx)
	p, err := a.h.RegisterPasskey.Handle(ctx, appaccess.RegisterPasskeyCommand{
		Caller: callerOf(ctx), Cookie: b.ceremony, Credential: req.Body.Credential, Name: req.Body.Name,
		UserAgent: b.userAgent, ClientIP: flaghttp.ClientOf(ctx).IP, Request: requestOf(ctx),
	})
	if err != nil {
		return nil, err
	}
	return RegisterMyPasskey201JSONResponse(passkeyOf(p)), nil
}

// RenameMyPasskey renames a passkey of the caller.
func (a *api) RenameMyPasskey(ctx context.Context, req RenameMyPasskeyRequestObject) (RenameMyPasskeyResponseObject, error) {
	passkey, err := passkeyIDOf(req.Passkey)
	if err != nil {
		return nil, err
	}
	p, err := a.h.RenamePasskey.Handle(ctx, appaccess.RenamePasskeyCommand{
		Caller: callerOf(ctx), Passkey: passkey, Name: req.Body.Name, Request: requestOf(ctx),
	})
	if err != nil {
		return nil, err
	}
	return RenameMyPasskey200JSONResponse(passkeyOf(p)), nil
}

// RemoveMyPasskey removes a passkey of the caller.
func (a *api) RemoveMyPasskey(ctx context.Context, req RemoveMyPasskeyRequestObject) (RemoveMyPasskeyResponseObject, error) {
	passkey, err := passkeyIDOf(req.Passkey)
	if err != nil {
		return nil, err
	}
	if err := a.removePasskeys(ctx, access.MemberID{}, &passkey); err != nil {
		return nil, err
	}
	return RemoveMyPasskey204Response{}, nil
}

// ListMemberPasskeys answers a member's passkeys.
func (a *api) ListMemberPasskeys(ctx context.Context, req ListMemberPasskeysRequestObject) (ListMemberPasskeysResponseObject, error) {
	member, err := memberIDOf(req.Member)
	if err != nil {
		return nil, err
	}
	passkeys, err := a.h.ListPasskeys.Handle(ctx, callerOf(ctx), member)
	if err != nil {
		return nil, err
	}
	return ListMemberPasskeys200JSONResponse(passkeyList(passkeys)), nil
}

// RemoveMemberPasskeys removes every passkey of a member.
func (a *api) RemoveMemberPasskeys(ctx context.Context, req RemoveMemberPasskeysRequestObject) (RemoveMemberPasskeysResponseObject, error) {
	member, err := memberIDOf(req.Member)
	if err != nil {
		return nil, err
	}
	if err := a.removePasskeys(ctx, member, nil); err != nil {
		return nil, err
	}
	return RemoveMemberPasskeys204Response{}, nil
}

// RemoveMemberPasskey removes a passkey of a member.
func (a *api) RemoveMemberPasskey(ctx context.Context, req RemoveMemberPasskeyRequestObject) (RemoveMemberPasskeyResponseObject, error) {
	member, err := memberIDOf(req.Member)
	if err != nil {
		return nil, err
	}
	passkey, err := passkeyIDOf(req.Passkey)
	if err != nil {
		return nil, err
	}
	if err := a.removePasskeys(ctx, member, &passkey); err != nil {
		return nil, err
	}
	return RemoveMemberPasskey204Response{}, nil
}

func (a *api) removePasskeys(ctx context.Context, member access.MemberID, passkey *access.PasskeyID) error {
	return a.h.RemovePasskeys.Handle(ctx, appaccess.RemovePasskeysCommand{
		Caller: callerOf(ctx), Member: member, Passkey: passkey, ClientIP: flaghttp.ClientOf(ctx).IP, Request: requestOf(ctx),
	})
}

// passkeyIDOf reads a passkey's identifier from a path; one that is not an
// identifier names no passkey.
func passkeyIDOf(s string) (access.PasskeyID, error) {
	passkey, err := id.Parse[access.Passkey](s)
	if err != nil {
		return access.PasskeyID{}, appaccess.ErrPasskeyNotFound
	}
	return passkey, nil
}

func passkeyList(passkeys []access.Passkey) PasskeyList {
	items := make([]Passkey, len(passkeys))
	for i, p := range passkeys {
		items[i] = passkeyOf(p)
	}
	return PasskeyList{Items: items}
}

func passkeyOf(p access.Passkey) Passkey {
	return Passkey{
		Id: openapi_types.UUID(p.ID.Bytes()), Name: p.Name, CreatedAt: p.CreatedAt, LastUsedAt: p.LastUsedAt,
		BackedUp: p.BackedUp, DeviceBound: p.DeviceBound(),
	}
}
