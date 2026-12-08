package access

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/netip"
	"slices"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// WebAuthn speaks the protocol browsers and authenticators create and use
// passkeys by. Every passkey is bound to the instance's public address.
type WebAuthn interface {
	PasskeyAvailability
	// CreationOptions returns what a browser asks an authenticator with to
	// create a passkey of m answering challenge, on one that holds none of
	// held, as the protocol's JSON.
	CreationOptions(m access.Member, challenge []byte, held []access.Passkey) (json.RawMessage, error)
	// VerifyCreation returns the passkey credential an authenticator created
	// for m in answer to challenge; ErrPasskeyRefused when the answer does not
	// prove one, or the authenticator did not verify who used it.
	VerifyCreation(m access.Member, challenge []byte, credential json.RawMessage) (access.PasskeyCredential, error)
	// RequestOptions returns what a browser asks an authenticator with to
	// answer challenge with one of held, as the protocol's JSON.
	RequestOptions(m access.Member, challenge []byte, held []access.Passkey) (json.RawMessage, error)
	// VerifyAssertion returns the use of one of held, passkeys of m, that
	// answers challenge; ErrPasskeyRefused when the answer does not prove one,
	// or the authenticator did not verify who used it.
	VerifyAssertion(m access.Member, challenge []byte, held []access.Passkey, credential json.RawMessage) (access.PasskeyAssertion, error)
	// DiscoveryOptions returns what a browser asks for any passkey of the
	// instance with, whoever holds it, to answer challenge, as the protocol's
	// JSON.
	DiscoveryOptions(challenge []byte) (json.RawMessage, error)
	// DiscoveredCredential returns the identifier of the credential an answer
	// to DiscoveryOptions says it was given with, which VerifyAssertion then
	// proves; ErrPasskeyRefused when the answer is none, or does not name the
	// member it is for, as a passkey found without one must.
	DiscoveredCredential(credential json.RawMessage) ([]byte, error)
}

// PasskeyAvailability tells whether the instance can have passkeys at all.
type PasskeyAvailability interface {
	// Available refuses, with access.ErrPasskeysUnavailable, an instance whose
	// public address is not known or is one no passkey can be bound to.
	Available() error
}

// passkeysAvailable returns the auth settings in force, refusing every
// operation on passkeys while the instance has switched them off, with
// experimental_feature_disabled, and while it can have none, with
// access.ErrPasskeysUnavailable. The switch comes first: an address is no use
// to an instance that wants no passkeys.
func passkeysAvailable(ctx context.Context, settings AuthSettingsReader, passkeys PasskeyAvailability) (access.AuthSettings, error) {
	s, err := settings.AuthSettings(ctx)
	if err != nil {
		return access.AuthSettings{}, err
	}
	if err := s.Features.Refusal(access.FeaturePasskeys); err != nil {
		return access.AuthSettings{}, err
	}
	return s, passkeys.Available()
}

// ErrPasskeyRefused is what a WebAuthn returns, with the reason, for an
// answer that proves nothing.
var ErrPasskeyRefused = errors.New("access: the authenticator's answer was refused")

// errPasskeyNotCreated refuses a registration that proved no passkey,
// whatever the reason: the challenge was used, expired or begun in another
// browser, or the answer is not the authenticator's. What to do is the same.
var errPasskeyNotCreated = apperrors.Invalid("invalid_passkey", "the passkey could not be verified; start again",
	apperrors.Violation{Pointer: "/credential", Code: "invalid_passkey", Detail: "the passkey could not be verified; start again"})

// ErrPasskeyNotFound answers an identifier no passkey of the member has.
var ErrPasskeyNotFound = apperrors.NotFound("not_found", "no passkey of the member has this identifier")

// ErrPasskeyRegistered refuses a passkey the instance holds already.
var ErrPasskeyRegistered = apperrors.Conflict("already_exists", "this passkey is registered already")

// PasskeyReader reads the passkeys members hold.
type PasskeyReader interface {
	// Passkeys returns the passkeys member holds, the oldest first.
	Passkeys(ctx context.Context, member access.MemberID) ([]access.Passkey, error)
}

// CeremonyStore keeps ceremonies while they last.
type CeremonyStore interface {
	CreateCeremony(ctx context.Context, c access.Ceremony) error
	// TakeCeremony deletes and returns the ceremony of member, zero for one
	// begun before its member was known, for purpose that
	// the cookie hashing to cookie binds to a browser and that has not expired
	// at at; ErrNotFound when there is none, which changes nothing.
	TakeCeremony(ctx context.Context, purpose access.CeremonyPurpose, member access.MemberID, cookie access.CeremonyCookieHash,
		at time.Time) (access.Ceremony, error)
}

// PasskeyStore is what managing passkeys needs.
type PasskeyStore interface {
	PasskeyReader
	CeremonyStore
	AuthSettingsSharer
	memberSessionReader
	// MemberByID returns the member with the identifier; ErrNotFound when
	// none has it.
	MemberByID(ctx context.Context, member access.MemberID) (access.Member, error)
	// LockMember returns the member, locked until the unit of work ends, and
	// whether they hold a password; ErrNotFound when none has the identifier.
	LockMember(ctx context.Context, member access.MemberID) (access.Member, bool, error)
	// CreatePasskey stores p; ErrPasskeyRegistered when its credential is
	// stored already.
	CreatePasskey(ctx context.Context, p access.Passkey) error
	RenamePasskey(ctx context.Context, passkey access.PasskeyID, name string) error
	DeletePasskey(ctx context.Context, passkey access.PasskeyID) error
}

// PasskeyDeps are what managing passkeys works with.
type PasskeyDeps struct {
	Tx    Transactor
	Store PasskeyStore
	// Settings say whether passkeys are switched on.
	Settings AuthSettingsReader
	WebAuthn WebAuthn
	Ways     *WaysIn
	Mail     *PasskeyMailer
	Audit    AuditLog
	Clock    clock.Clock
	IDs      *id.Source
	Random   io.Reader
}

// available refuses an operation of a member on their own passkeys while
// passkeys are switched off or the instance can have none.
func (d PasskeyDeps) available(ctx context.Context) error {
	_, err := passkeysAvailable(ctx, d.Settings, d.WebAuthn)
	return err
}

// hold returns the auth settings as stored and holds them against a change
// until the unit of work ctx carries ends, refusing an operation of a member
// on their own passkeys while those are switched off. A replica that has not
// heard of the switch yet, or a request it overtook, is refused here. It is
// taken before the member's lock, the order a sign-in takes.
func (d PasskeyDeps) hold(ctx context.Context) (access.AuthSettings, error) {
	settings, err := d.Store.ShareAuthSettings(ctx)
	if err != nil {
		return access.AuthSettings{}, err
	}
	return settings, settings.Features.Refusal(access.FeaturePasskeys)
}

// PasskeyCeremony is a ceremony just begun, for the browser.
type PasskeyCeremony struct {
	// Options are what the browser asks the authenticator with.
	Options json.RawMessage
	// Cookie binds the ceremony to the browser for Lifetime.
	Cookie   secret.String
	Lifetime time.Duration
}

// beginCeremony stores a ceremony of member for purpose and returns it as the
// browser is given it, with the options for its challenge.
func beginCeremony(ctx context.Context, store CeremonyStore, c clock.Clock, ids *id.Source, random io.Reader,
	purpose access.CeremonyPurpose, member access.MemberID, options func(challenge []byte) (json.RawMessage, error),
) (PasskeyCeremony, error) {
	ceremony, cookie := access.NewCeremony(id.New[access.Ceremony](ids), purpose, member, c.Now(), random)
	opts, err := options(ceremony.Challenge)
	if err != nil {
		return PasskeyCeremony{}, err
	}
	if err := store.CreateCeremony(ctx, ceremony); err != nil {
		return PasskeyCeremony{}, err
	}
	return PasskeyCeremony{Options: opts, Cookie: cookie, Lifetime: access.CeremonyLifetime}, nil
}

// takeCeremony uses up the ceremony of member for purpose that cookie binds
// to the caller's browser, whatever its answer proves to be, so a challenge
// is answered once; ErrNotFound when the browser holds none.
func takeCeremony(ctx context.Context, store CeremonyStore, purpose access.CeremonyPurpose, member access.MemberID, cookie string, at time.Time,
) (access.Ceremony, error) {
	hash, ok := access.ParseCeremonyCookie(cookie)
	if !ok {
		return access.Ceremony{}, ErrNotFound
	}
	return store.TakeCeremony(ctx, purpose, member, hash, at)
}

// ListPasskeys answers the passkeys a member holds.
type ListPasskeys struct{ d PasskeyDeps }

// NewListPasskeys returns the query.
func NewListPasskeys(d PasskeyDeps) *ListPasskeys { return &ListPasskeys{d: d} }

// Handle returns the passkeys of member, the caller's own when member is
// zero, the oldest first. An unknown member is ErrMemberNotFound. A member
// named is listed while passkeys are switched off too: they are kept
// meanwhile, and an instance admin can clear them up.
func (h *ListPasskeys) Handle(ctx context.Context, caller access.Caller, member access.MemberID) ([]access.Passkey, error) {
	if member.IsZero() {
		if caller.Member == nil {
			return nil, access.ErrSessionRequired
		}
		if err := h.d.available(ctx); err != nil {
			return nil, err
		}
		return h.d.Store.Passkeys(ctx, caller.Member.ID)
	}
	if err := h.d.WebAuthn.Available(); err != nil {
		return nil, err
	}
	if _, err := h.d.Store.MemberByID(ctx, member); errors.Is(err, ErrNotFound) {
		return nil, ErrMemberNotFound
	} else if err != nil {
		return nil, err
	}
	return h.d.Store.Passkeys(ctx, member)
}

// BeginPasskeyRegistration begins registering a passkey of the caller.
type BeginPasskeyRegistration struct{ d PasskeyDeps }

// NewBeginPasskeyRegistration returns the handler.
func NewBeginPasskeyRegistration(d PasskeyDeps) *BeginPasskeyRegistration {
	return &BeginPasskeyRegistration{d: d}
}

// Handle begins a ceremony the caller's browser creates a passkey in. A
// member who holds as many as they may is refused access.ErrPasskeyLimit
// before their device creates one the instance would not take.
func (h *BeginPasskeyRegistration) Handle(ctx context.Context, caller access.Caller) (PasskeyCeremony, error) {
	if caller.Member == nil || caller.Session == nil {
		return PasskeyCeremony{}, access.ErrSessionRequired
	}
	if err := h.d.available(ctx); err != nil {
		return PasskeyCeremony{}, err
	}
	return h.d.beginCreation(ctx, access.CeremonyRegister, *caller.Member)
}

// beginCreation begins a ceremony for purpose in which a browser creates a
// passkey of m; access.ErrPasskeyLimit when m holds as many as they may.
func (d PasskeyDeps) beginCreation(ctx context.Context, purpose access.CeremonyPurpose, m access.Member) (PasskeyCeremony, error) {
	held, err := d.Store.Passkeys(ctx, m.ID)
	if err != nil {
		return PasskeyCeremony{}, err
	}
	if err := access.CheckPasskeyLimit(len(held)); err != nil {
		return PasskeyCeremony{}, err
	}
	return beginCeremony(ctx, d.Store, d.Clock, d.IDs, d.Random, purpose, m.ID, func(challenge []byte) (json.RawMessage, error) {
		return d.WebAuthn.CreationOptions(m, challenge, held)
	})
}

// created uses up the ceremony of m for purpose that cookie binds to the
// caller's browser, and returns the passkey credential proves was created in
// it, named name and not stored yet; errPasskeyNotCreated when it proves none.
func (d PasskeyDeps) created(ctx context.Context, purpose access.CeremonyPurpose, m access.Member, cookie string, credential json.RawMessage,
	name string, now time.Time,
) (access.Passkey, error) {
	ceremony, err := takeCeremony(ctx, d.Store, purpose, m.ID, cookie, now)
	if errors.Is(err, ErrNotFound) {
		return access.Passkey{}, errPasskeyNotCreated
	}
	if err != nil {
		return access.Passkey{}, err
	}
	verified, err := d.WebAuthn.VerifyCreation(m, ceremony.Challenge, credential)
	if errors.Is(err, ErrPasskeyRefused) {
		return access.Passkey{}, errPasskeyNotCreated.WithCause(err)
	}
	if err != nil {
		return access.Passkey{}, err
	}
	return access.Passkey{PasskeyCredential: verified, ID: id.New[access.Passkey](d.IDs), Member: m.ID, Name: name, CreatedAt: now}, nil
}

// RegisterPasskey finishes registering a passkey of the caller.
type RegisterPasskey struct{ d PasskeyDeps }

// NewRegisterPasskey returns the handler.
func NewRegisterPasskey(d PasskeyDeps) *RegisterPasskey { return &RegisterPasskey{d: d} }

// RegisterPasskeyCommand is the answer of the authenticator to the ceremony
// the caller's browser began.
type RegisterPasskeyCommand struct {
	Caller access.Caller
	// Cookie is the ceremony cookie the browser sent, "" for none.
	Cookie     string
	Credential json.RawMessage
	// Name is the passkey's, nil to name it after the platform UserAgent
	// names.
	Name      *string
	UserAgent string
	// ClientIP is where the passkey was registered from, which the mail names.
	ClientIP netip.Addr
	Request  governance.Request
}

// Handle stores the passkey the answer proves, records passkey.registered and
// mails its member, in one unit of work. The name is judged first, so a wrong
// one costs no ceremony. An answer that proves none, to a challenge used or
// expired or begun in another browser, is refused and registers nothing.
func (h *RegisterPasskey) Handle(ctx context.Context, cmd RegisterPasskeyCommand) (access.Passkey, error) {
	if cmd.Caller.Member == nil || cmd.Caller.Session == nil {
		return access.Passkey{}, access.ErrSessionRequired
	}
	if err := h.d.available(ctx); err != nil {
		return access.Passkey{}, err
	}
	name, err := access.NewPasskeyName(cmd.Name, cmd.UserAgent)
	if err != nil {
		return access.Passkey{}, err
	}
	now := h.d.Clock.Now()
	p, err := h.d.created(ctx, access.CeremonyRegister, *cmd.Caller.Member, cmd.Cookie, cmd.Credential, name, now)
	if err != nil {
		return access.Passkey{}, err
	}
	return p, h.d.Tx.Within(ctx, func(ctx context.Context) error {
		settings, err := h.d.hold(ctx)
		if err != nil {
			return err
		}
		m, _, err := h.d.Store.LockMember(ctx, p.Member)
		if err != nil {
			return err
		}
		if m.Status != access.MemberActive {
			// Deactivated since the request was authenticated.
			return access.ErrSessionExpired
		}
		if err = checkSessionStands(ctx, h.d.Store, m, cmd.Caller.Session.ID, settings, now); err != nil {
			return err
		}
		record, err := h.d.add(ctx, m, p, cmd.ClientIP, cmd.Request.ID)
		if err != nil {
			return err
		}
		return recordAll(ctx, h.d.Audit, h.d.IDs, now, cmd.Request, record)
	})
}

// add stores p, a passkey of m created on a device at address, mails m and
// returns the passkey.registered to record, in the unit of work ctx carries,
// which holds m locked.
func (d PasskeyDeps) add(ctx context.Context, m access.Member, p access.Passkey, address netip.Addr, requestID string) (governance.Record, error) {
	held, err := d.Store.Passkeys(ctx, m.ID)
	if err != nil {
		return governance.Record{}, err
	}
	if err := access.CheckPasskeyLimit(len(held)); err != nil {
		return governance.Record{}, err
	}
	if err := d.Store.CreatePasskey(ctx, p); err != nil {
		return governance.Record{}, err
	}
	if err := d.Mail.added(ctx, m, p, address, requestID); err != nil {
		return governance.Record{}, err
	}
	return governance.Record{Action: "passkey.registered", Entity: passkeyEntity(p), After: passkeyValues(m, p)}, nil
}

// passkeyEntity is p as the entity of an audit entry, keyed by its name.
func passkeyEntity(p access.Passkey) governance.Entity {
	return governance.Entity{Kind: "passkey", ID: p.ID.String(), Key: p.Name}
}

// passkeyValues is p, a passkey of m, as an audit entry tells it: what a
// person knows it by, never its credential.
func passkeyValues(m access.Member, p access.Passkey) map[string]any {
	return map[string]any{
		"name": p.Name, "device_bound": p.DeviceBound(), "member_id": m.ID.String(), "member_email": m.Email,
	}
}

// RenamePasskey renames a passkey of the caller.
type RenamePasskey struct{ d PasskeyDeps }

// NewRenamePasskey returns the handler.
func NewRenamePasskey(d PasskeyDeps) *RenamePasskey { return &RenamePasskey{d: d} }

// RenamePasskeyCommand is one renaming.
type RenamePasskeyCommand struct {
	Caller  access.Caller
	Passkey access.PasskeyID
	Name    string
	Request governance.Request
}

// Handle renames the passkey, records passkey.renamed and returns it renamed;
// the name it has already changes and records nothing. A passkey that is not
// the caller's is ErrPasskeyNotFound.
func (h *RenamePasskey) Handle(ctx context.Context, cmd RenamePasskeyCommand) (access.Passkey, error) {
	if cmd.Caller.Member == nil || cmd.Caller.Session == nil {
		return access.Passkey{}, access.ErrSessionRequired
	}
	if err := h.d.available(ctx); err != nil {
		return access.Passkey{}, err
	}
	name, err := access.PasskeyName(cmd.Name)
	if err != nil {
		return access.Passkey{}, err
	}
	var renamed access.Passkey
	err = h.d.Tx.Within(ctx, func(ctx context.Context) error {
		if _, holdErr := h.d.hold(ctx); holdErr != nil {
			return holdErr
		}
		m, held, lockErr := lockPasskeys(ctx, h.d.Store, cmd.Caller.Member.ID)
		if lockErr != nil {
			return lockErr
		}
		i := slices.IndexFunc(held, func(p access.Passkey) bool { return p.ID == cmd.Passkey })
		if i < 0 {
			return ErrPasskeyNotFound
		}
		renamed = held[i]
		if renamed.Name == name {
			return nil
		}
		before := renamed.Name
		renamed.Name = name
		if renameErr := h.d.Store.RenamePasskey(ctx, renamed.ID, name); renameErr != nil {
			return renameErr
		}
		return recordAll(ctx, h.d.Audit, h.d.IDs, h.d.Clock.Now(), cmd.Request, governance.Record{
			Action: "passkey.renamed", Entity: passkeyEntity(renamed),
			Before: map[string]any{"name": before},
			After:  map[string]any{"name": name, "member_id": m.ID.String(), "member_email": m.Email},
		})
	})
	return renamed, err
}

// lockPasskeys locks member until the unit of work ends, and returns them
// with the passkeys they hold, which no other change touches meanwhile.
func lockPasskeys(ctx context.Context, store PasskeyStore, member access.MemberID) (access.Member, []access.Passkey, error) {
	m, _, err := store.LockMember(ctx, member)
	if errors.Is(err, ErrNotFound) {
		return access.Member{}, nil, ErrMemberNotFound
	}
	if err != nil {
		return access.Member{}, nil, err
	}
	held, err := store.Passkeys(ctx, m.ID)
	return m, held, err
}

// RemovePasskeys removes passkeys of a member: the member one of their own,
// an instance admin any or all of somebody's.
type RemovePasskeys struct{ d PasskeyDeps }

// NewRemovePasskeys returns the handler.
func NewRemovePasskeys(d PasskeyDeps) *RemovePasskeys { return &RemovePasskeys{d: d} }

// RemovePasskeysCommand selects what is removed: Passkey, or every passkey
// when it is nil, of Member, or of the caller when Member is zero.
type RemovePasskeysCommand struct {
	Caller  access.Caller
	Member  access.MemberID
	Passkey *access.PasskeyID
	// ClientIP is where the member removed their own from, which the mail
	// names.
	ClientIP netip.Addr
	Request  governance.Request
}

// Handle removes the passkeys cmd selects, records one passkey.removed for
// each and mails the member once, in one unit of work; removing every passkey
// of a member who holds none does nothing. A passkey that is not the member's
// is ErrPasskeyNotFound, an unknown member ErrMemberNotFound.
//
// An instance admin removes another member's passkeys whatever way in remains
// to them: that is how a lost one is recovered from, with a password reset
// after it. The caller's own, whichever route names them, go only from a
// session that proved recently who its member is, so neither a leaked token
// nor a session left open strips a member of them, and only while another
// way in remains: access.ErrLastAuthMethod otherwise. They stay while passkeys
// are switched off, when the password alone proves who the member is: whoever
// learned it would otherwise take the second factor away for good. An instance
// admin still removes those of another member then.
func (h *RemovePasskeys) Handle(ctx context.Context, cmd RemovePasskeysCommand) error {
	now := h.d.Clock.Now()
	own := cmd.Member.IsZero() || (cmd.Caller.Member != nil && cmd.Caller.Member.ID == cmd.Member)
	if own {
		if cmd.Caller.Member == nil || cmd.Caller.Session == nil {
			return access.ErrSessionRequired
		}
		// First, so that nobody is sent to re-authenticate for nothing.
		if err := h.d.available(ctx); err != nil {
			return err
		}
		if !cmd.Caller.Session.RecentlyAuthenticated(now) {
			return access.ErrReauthenticationRequired
		}
		cmd.Member = cmd.Caller.Member.ID
	} else if err := h.d.WebAuthn.Available(); err != nil {
		return err
	}
	return h.d.Tx.Within(ctx, func(ctx context.Context) error {
		var settings access.AuthSettings
		if own {
			var err error
			if settings, err = h.d.hold(ctx); err != nil {
				return err
			}
		}
		m, held, err := lockPasskeys(ctx, h.d.Store, cmd.Member)
		if err != nil {
			return err
		}
		removed := held
		if cmd.Passkey != nil {
			removed = slices.DeleteFunc(slices.Clone(held), func(p access.Passkey) bool { return p.ID != *cmd.Passkey })
			if len(removed) == 0 {
				return ErrPasskeyNotFound
			}
		}
		if len(removed) == 0 {
			return nil
		}
		if own {
			if err := h.ensureWayIn(ctx, m, settings, len(held)-len(removed)); err != nil {
				return err
			}
		}
		records := make([]governance.Record, len(removed))
		for i, p := range removed {
			if err := h.d.Store.DeletePasskey(ctx, p.ID); err != nil {
				return err
			}
			records[i] = governance.Record{Action: "passkey.removed", Entity: passkeyEntity(p), Before: passkeyValues(m, p)}
		}
		if err := h.d.Mail.removed(ctx, m, removed, own, cmd.ClientIP, cmd.Request.ID); err != nil {
			return err
		}
		return recordAll(ctx, h.d.Audit, h.d.IDs, now, cmd.Request, records...)
	})
}

// ensureWayIn refuses leaving m without a way in when remaining passkeys of
// theirs stay, judged under settings.
func (h *RemovePasskeys) ensureWayIn(ctx context.Context, m access.Member, settings access.AuthSettings, remaining int) error {
	methods, err := h.d.Ways.methodsUnder(ctx, m, settings)
	if err != nil {
		return err
	}
	if !methods.KeepsWayInWithPasskeys(remaining) {
		return access.ErrLastAuthMethod
	}
	return nil
}
