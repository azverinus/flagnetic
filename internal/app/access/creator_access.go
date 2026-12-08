package access

import (
	"context"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// IdentityUnlinker is what the access context asks of the identity context to
// end every way in a member holds at auth providers.
type IdentityUnlinker interface {
	// HoldProviders holds, until the unit of work ends, the auth providers
	// member holds an identity at. It comes before the instance admins and the
	// member are locked, the order every change of access takes.
	HoldProviders(ctx context.Context, member access.MemberID) error
	// UnlinkAll unlinks every identity of member but the one with the
	// identifier keep ("" to keep none), with what each provider gave them for
	// it, recording identity.unlinked for each in req's name, and returns how
	// many there were.
	UnlinkAll(ctx context.Context, member access.Member, keep string, req governance.Request) (int, error)
}

// CreatorAccessStore is what ending a creator's access to a member needs.
type CreatorAccessStore interface {
	LockInstanceAdmins(ctx context.Context) error
	LockMember(ctx context.Context, member access.MemberID) (access.Member, bool, error)
	// RemoveCreatorPassword removes the password of member, if they hold one,
	// and the mark that their creator set it.
	RemoveCreatorPassword(ctx context.Context, member access.MemberID, at time.Time) error
	RevokeMemberSessions(ctx context.Context, member access.MemberID, at time.Time) (int, error)
	RevokePersonalTokens(ctx context.Context, member access.MemberID, at time.Time) (int, error)
	ConsumePasswordResets(ctx context.Context, member access.MemberID, at time.Time) (int, error)
	PasskeyReader
	DeletePasskey(ctx context.Context, passkey access.PasskeyID) error
}

// CreatorAccess ends what whoever created a member with a password can still
// reach them through: the password they chose, and every session, personal
// access token, passkey and identity opened while it worked, any of which may
// be the creator's own. It is ended once somebody proves to be the member
// without that password, before they are given anything more: a project owner
// would otherwise sign in as the instance admin a group mapping makes of the
// person they created. A member whose creator set no password, or who has
// reset or changed it since, is left as they are.
type CreatorAccess struct {
	store      CreatorAccessStore
	identities IdentityUnlinker
	audit      AuditLog
	clock      clock.Clock
	ids        *id.Source
}

// NewCreatorAccess returns the service.
func NewCreatorAccess(store CreatorAccessStore, identities IdentityUnlinker, audit AuditLog, clk clock.Clock, ids *id.Source) *CreatorAccess {
	return &CreatorAccess{store: store, identities: identities, audit: audit, clock: clk, ids: ids}
}

// hold takes what ending the access of m's creator locks before m: the auth
// providers of m's identities, then the instance admins, since unlinking an
// identity may take instance admin back. m is as read before they were locked:
// the mark is only ever removed, so a member without it needs nothing held.
func (c *CreatorAccess) hold(ctx context.Context, m access.Member) error {
	if !m.CreatorSetPassword {
		return nil
	}
	if err := c.identities.HoldProviders(ctx, m.ID); err != nil {
		return err
	}
	return c.store.LockInstanceAdmins(ctx)
}

// end removes the password of m, whom the unit of work holds locked after the
// instance admins, and everything opened with it but the identity keep, and
// ends their open password resets, so no old link sets a password again. It
// returns what an audit entry tells of it; nothing for a member who is not
// marked.
func (c *CreatorAccess) end(ctx context.Context, m access.Member, holdsPassword bool, keep string, now time.Time, req governance.Request,
) (map[string]any, error) {
	if !m.CreatorSetPassword {
		return nil, nil
	}
	if err := c.store.RemoveCreatorPassword(ctx, m.ID, now); err != nil {
		return nil, err
	}
	if _, err := c.store.ConsumePasswordResets(ctx, m.ID, now); err != nil {
		return nil, err
	}
	ended, err := c.endOpened(ctx, m, keep, now, req)
	if err == nil && holdsPassword {
		ended["password_removed"] = true
	}
	return ended, err
}

// endOpened ends what was opened while the creator's password worked: every
// session, personal access token and passkey of m, and every identity but
// keep. Passkeys and identities go even while their experimental feature is
// off, or they would sign their holder in again once it is on.
func (c *CreatorAccess) endOpened(ctx context.Context, m access.Member, keep string, now time.Time, req governance.Request) (map[string]any, error) {
	sessions, err := c.store.RevokeMemberSessions(ctx, m.ID, now)
	if err != nil {
		return nil, err
	}
	tokens, err := c.store.RevokePersonalTokens(ctx, m.ID, now)
	if err != nil {
		return nil, err
	}
	passkeys, err := c.store.Passkeys(ctx, m.ID)
	if err != nil {
		return nil, err
	}
	records := make([]governance.Record, len(passkeys))
	for i, p := range passkeys {
		if err = c.store.DeletePasskey(ctx, p.ID); err != nil {
			return nil, err
		}
		records[i] = governance.Record{Action: "passkey.removed", Entity: passkeyEntity(p), Before: passkeyValues(m, p)}
	}
	if err = recordAll(ctx, c.audit, c.ids, now, req, records...); err != nil {
		return nil, err
	}
	identities, err := c.identities.UnlinkAll(ctx, m, keep, req)
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"sessions_revoked": sessions, "tokens_revoked": tokens, "passkeys_removed": len(passkeys), "identities_unlinked": identities,
	}, nil
}

// SSOTakeover is a member an auth provider vouches for as the holder of their
// email.
type SSOTakeover struct {
	Member access.MemberID
	// Identity is the identifier of the identity they sign in through, "" for
	// one about to be linked.
	Identity string
	// Provider is the slug of the auth provider.
	Provider  string
	RequestID string
}

// EndForSSO ends the access of the creator of a member signing in through an
// auth provider that vouches for their email, recording member.updated with
// what ended, in the member's name. The unit of work holds the providers of
// the member's identities and the instance admins already.
func (c *CreatorAccess) EndForSSO(ctx context.Context, in SSOTakeover) error {
	now := c.clock.Now()
	m, holdsPassword, err := c.store.LockMember(ctx, in.Member)
	if err != nil {
		return err
	}
	req := governance.Request{Actor: memberActor(m), ID: in.RequestID}
	ended, err := c.end(ctx, m, holdsPassword, in.Identity, now, req)
	if err != nil || ended == nil {
		return err
	}
	ended["provider"] = in.Provider
	return recordAll(ctx, c.audit, c.ids, now, req, governance.Record{Action: "member.updated", Entity: memberEntity(m), After: ended})
}
