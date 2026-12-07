package access_test

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/url"
	"testing"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/infra/out/password"
	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	"github.com/azverinus/flagnetic/internal/infra/out/webauthn"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
	"github.com/azverinus/flagnetic/internal/testkit"
)

const passkeyOrigin = "http://localhost:8080"

// heldProtocol runs meanwhile once an authenticator's answer is verified and
// before what it proves is recorded.
type heldProtocol struct {
	appaccess.WebAuthn
	meanwhile func()
}

func (h heldProtocol) VerifyCreation(m access.Member, challenge []byte, credential json.RawMessage) (access.PasskeyCredential, error) {
	c, err := h.WebAuthn.VerifyCreation(m, challenge, credential)
	h.meanwhile()
	return c, err
}

func (h heldProtocol) VerifyAssertion(m access.Member, challenge []byte, held []access.Passkey, credential json.RawMessage) (access.PasskeyAssertion, error) {
	a, err := h.WebAuthn.VerifyAssertion(m, challenge, held, credential)
	h.meanwhile()
	return a, err
}

// passkeyHolder is a member signed in, with the device their passkeys are on.
type passkeyHolder struct {
	member testkit.Member
	caller access.Caller
	device *testkit.Authenticator
}

func newPasskeyHolder(t *testing.T) passkeyHolder {
	t.Helper()
	testkit.SwitchOn(t, testkit.Pool(t), access.FeaturePasskeys)
	m := testkit.NewMember(t, testkit.Pool(t))
	signedIn, err := newSignIn(t, password.NewHasher(password.DefaultParams)).Handle(t.Context(),
		appaccess.SignInCommand{Email: m.Email, Password: secret.New(m.Password), ClientIP: anAddress()})
	if err != nil {
		t.Fatal(err)
	}
	return passkeyHolder{member: m, caller: signedIn.Caller, device: testkit.NewSyncedAuthenticator(passkeyOrigin)}
}

func (h passkeyHolder) request() governance.Request {
	return governance.Request{Actor: appaccess.ActorOf(h.caller)}
}

// switchPasskeysOff switches passkeys off until the test ends.
func switchPasskeysOff(t *testing.T) {
	t.Helper()
	pool := testkit.Pool(t)
	if err := pgaccess.NewStore(pool).SwitchExperimentalFeature(t.Context(), access.FeaturePasskeys, false); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := pgaccess.NewStore(pool).SwitchExperimentalFeature(context.Background(), access.FeaturePasskeys, true); err != nil {
			t.Error(err)
		}
	})
}

func protocolHeld(t *testing.T, meanwhile func()) appaccess.WebAuthn {
	t.Helper()
	base, err := url.Parse(passkeyOrigin)
	if err != nil {
		t.Fatal(err)
	}
	return heldProtocol{webauthn.New(base), meanwhile}
}

// register registers a passkey of h, running meanwhile before it is stored.
func (h passkeyHolder) register(t *testing.T, meanwhile func()) (access.Passkey, error) {
	t.Helper()
	pool := testkit.Pool(t)
	store, c := pgaccess.NewStore(pool), clock.System{}
	d := appaccess.PasskeyDeps{
		Tx: postgres.NewTransactor(pool), Store: store, Settings: store, WebAuthn: protocolHeld(t, meanwhile), Mail: appaccess.NewPasskeyMailer(nil, store),
		Audit: testkit.Record(pool), Clock: c, IDs: id.NewSource(c), Random: rand.Reader,
	}
	begun, err := appaccess.NewBeginPasskeyRegistration(d).Handle(t.Context(), h.caller)
	if err != nil {
		t.Fatal(err)
	}
	return appaccess.NewRegisterPasskey(d).Handle(t.Context(), appaccess.RegisterPasskeyCommand{
		Caller: h.caller, Cookie: begun.Cookie.Reveal(), Credential: h.device.Create(t, begun.Options), ClientIP: anAddress(), Request: h.request(),
	})
}

func TestAPasskeyOfAMemberDeactivatedMeanwhileIsNotRegistered(t *testing.T) {
	h := newPasskeyHolder(t)
	_, err := h.register(t, func() { deactivate(t, h.member) })
	if !errors.Is(err, access.ErrSessionExpired) {
		t.Errorf("registering for a member deactivated meanwhile = %v, want session_expired", err)
	}
	if held, err := pgaccess.NewStore(testkit.Pool(t)).Passkeys(t.Context(), h.member.ID); err != nil || len(held) != 0 {
		t.Errorf("the passkeys = %+v, %v; want none", held, err)
	}
}

// settingsRead are auth settings as a replica read them once, before a change
// it has not heard of.
type settingsRead access.AuthSettings

func (s settingsRead) AuthSettings(context.Context) (access.AuthSettings, error) {
	return access.AuthSettings(s), nil
}

func TestAMemberChangesNoPasskeyOnAReplicaThatHasNotHeardTheyAreSwitchedOff(t *testing.T) {
	h := newPasskeyHolder(t)
	p, err := h.register(t, func() {})
	if err != nil {
		t.Fatal(err)
	}
	pool, c := testkit.Pool(t), clock.System{}
	store := pgaccess.NewStore(pool)
	before, err := store.AuthSettings(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	d := appaccess.PasskeyDeps{
		Tx: postgres.NewTransactor(pool), Store: store, Settings: settingsRead(before), WebAuthn: protocolHeld(t, func() {}),
		Ways: appaccess.NewWaysIn(store, holdsIdentity("corp"), store, protocolHeld(t, func() {})),
		Mail: appaccess.NewPasskeyMailer(nil, store), Audit: testkit.Record(pool), Clock: c, IDs: id.NewSource(c), Random: rand.Reader,
	}
	phone := testkit.NewSyncedAuthenticator(passkeyOrigin)
	begun, err := appaccess.NewBeginPasskeyRegistration(d).Handle(t.Context(), h.caller)
	if err != nil {
		t.Fatal(err)
	}
	switchPasskeysOff(t)
	for operation, err := range map[string]error{
		"register": second(appaccess.NewRegisterPasskey(d).Handle(t.Context(), appaccess.RegisterPasskeyCommand{
			Caller: h.caller, Cookie: begun.Cookie.Reveal(), Credential: phone.Create(t, begun.Options), ClientIP: anAddress(), Request: h.request(),
		})),
		"rename": second(appaccess.NewRenamePasskey(d).Handle(t.Context(), appaccess.RenamePasskeyCommand{
			Caller: h.caller, Passkey: p.ID, Name: "Desk", Request: h.request(),
		})),
		"remove": appaccess.NewRemovePasskeys(d).Handle(t.Context(), appaccess.RemovePasskeysCommand{
			Caller: h.caller, Passkey: &p.ID, ClientIP: anAddress(), Request: h.request(),
		}),
	} {
		if codeOf(err) != "experimental_feature_disabled" {
			t.Errorf("%s = %v, want experimental_feature_disabled", operation, err)
		}
	}
	if held, err := store.Passkeys(t.Context(), h.member.ID); err != nil || len(held) != 1 || held[0].Name != p.Name {
		t.Errorf("the passkeys = %+v, %v; want the one held before, as it was", held, err)
	}
}

func TestACredentialIsRegisteredOnce(t *testing.T) {
	h := newPasskeyHolder(t)
	p, err := h.register(t, func() {})
	if err != nil {
		t.Fatal(err)
	}
	again := p
	again.ID = id.New[access.Passkey](id.NewSource(clock.System{}))
	if err := pgaccess.NewStore(testkit.Pool(t)).CreatePasskey(t.Context(), again); codeOf(err) != "already_exists" {
		t.Errorf("storing the same credential again = %v, want already_exists", err)
	}
}

func TestAPasskeyReauthenticationHeldWhileWhatItProvesChangesIsRefused(t *testing.T) {
	store := func(t *testing.T) *pgaccess.Store { t.Helper(); return pgaccess.NewStore(testkit.Pool(t)) }
	for name, tt := range map[string]struct {
		meanwhile func(t *testing.T, h passkeyHolder, p access.Passkey)
		want      string
	}{
		"the passkey is removed": {func(t *testing.T, _ passkeyHolder, p access.Passkey) {
			t.Helper()
			if err := store(t).DeletePasskey(t.Context(), p.ID); err != nil {
				t.Fatal(err)
			}
		}, "invalid_credentials"},
		"the session is revoked": {func(t *testing.T, h passkeyHolder, _ access.Passkey) {
			t.Helper()
			if _, err := store(t).RevokeSessions(t.Context(), []access.SessionID{h.caller.Session.ID}, clock.System{}.Now()); err != nil {
				t.Fatal(err)
			}
		}, "session_expired"},
		"the member is deactivated": {func(t *testing.T, h passkeyHolder, _ access.Passkey) {
			t.Helper()
			deactivate(t, h.member)
		}, "session_expired"},
		"passkeys are switched off": {func(t *testing.T, _ passkeyHolder, _ access.Passkey) {
			t.Helper()
			switchPasskeysOff(t)
		}, "experimental_feature_disabled"},
	} {
		t.Run(name, func(t *testing.T) {
			h := newPasskeyHolder(t)
			p, err := h.register(t, func() {})
			if err != nil {
				t.Fatal(err)
			}
			pool, c := testkit.Pool(t), clock.System{}
			d := appaccess.PasskeyReauthenticationDeps{
				Tx: postgres.NewTransactor(pool), Store: store(t), Settings: store(t), WebAuthn: protocolHeld(t, func() { tt.meanwhile(t, h, p) }),
				Audit: testkit.Record(pool), Clock: c, IDs: id.NewSource(c), Random: rand.Reader, Logger: testkit.NewLogSink().Logger(),
			}
			begun, err := appaccess.NewBeginPasskeyReauthentication(d).Handle(t.Context(), h.caller)
			if err != nil {
				t.Fatal(err)
			}
			err = appaccess.NewReauthenticateWithPasskey(d).Handle(t.Context(), appaccess.ReauthenticateWithPasskeyCommand{
				Caller: h.caller, Cookie: begun.Cookie.Reveal(), Credential: h.device.Get(t, begun.Options), ClientIP: anAddress(), Request: h.request(),
			})
			if codeOf(err) != tt.want {
				t.Errorf("the re-authentication held meanwhile = %v, want %s", err, tt.want)
			}
		})
	}
}

func TestOnlyASessionManagesItsMembersPasskeys(t *testing.T) {
	member := access.Member{ID: access.MemberID{}}
	d, r := appaccess.PasskeyDeps{Clock: clock.System{}}, appaccess.PasskeyReauthenticationDeps{}
	for name, caller := range map[string]access.Caller{
		"no member":                  {},
		"a member without a session": {Member: &member},
	} {
		for operation, err := range map[string]error{
			"begin registering": second(appaccess.NewBeginPasskeyRegistration(d).Handle(t.Context(), caller)),
			"register":          second(appaccess.NewRegisterPasskey(d).Handle(t.Context(), appaccess.RegisterPasskeyCommand{Caller: caller})),
			"rename":            second(appaccess.NewRenamePasskey(d).Handle(t.Context(), appaccess.RenamePasskeyCommand{Caller: caller})),
			"remove":            appaccess.NewRemovePasskeys(d).Handle(t.Context(), appaccess.RemovePasskeysCommand{Caller: caller}),
			"begin proving":     second(appaccess.NewBeginPasskeyReauthentication(r).Handle(t.Context(), caller)),
			"prove":             appaccess.NewReauthenticateWithPasskey(r).Handle(t.Context(), appaccess.ReauthenticateWithPasskeyCommand{Caller: caller}),
		} {
			if !errors.Is(err, access.ErrSessionRequired) {
				t.Errorf("%s by %s = %v, want session_required", operation, name, err)
			}
		}
	}
}

func second[T any](_ T, err error) error { return err }
