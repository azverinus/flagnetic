package identity

import (
	"context"
	"errors"

	"github.com/azverinus/flagnetic/internal/domain/identity"
)

// Reauthentication is a member proving again, through a provider, who they
// are.
type Reauthentication struct {
	Member MemberRecord
	// Session is the session of theirs they proved it in.
	Session identity.SessionID
	// Kind is the protocol of the provider, Provider its slug.
	Kind      identity.Kind
	Provider  string
	RequestID string
}

// startReauthentication begins proving again who the member signed in is. It
// starts only in a live session, which the attempt is bound to: without one
// there is nobody to prove, so the browser goes to the sign-in page and never
// to the provider.
func (h *StartSignIn) startReauthentication(ctx context.Context, cmd StartCommand) (Started, error) {
	member, session, ok, err := h.d.Sessions.SessionOf(ctx, cmd.SessionCookie)
	if err != nil {
		return Started{}, err
	}
	if !ok {
		return Started{}, fail(CodeAttemptMismatch, errors.New("no session to re-authenticate"))
	}
	started, err := h.start(ctx, cmd.Slug, cmd.ReturnTo, &binding{intent: identity.IntentReauthenticate, member: member, session: session})
	return started, inIntent(identity.IntentReauthenticate, err)
}

// reauthenticate completes a re-authentication: in the session that started
// it, a verified subject linked to the member who started it proves who they
// are, and the session records it. It opens no session, links nothing and
// applies no groups. A browser whose session is not that one, or a person who
// is not that member, changes nothing: otherwise whoever holds a stolen
// session could vouch for it with an account of their own. Nor does a member
// in none of the groups the provider requires, whom it would not sign in.
func (h *CompleteSignIn) reauthenticate(ctx context.Context, p identity.Provider, attempt identity.Attempt, cmd CompleteCommand) (SignedIn, error) {
	member, session, ok, err := h.d.Sessions.SessionOf(ctx, cmd.SessionCookie)
	if err != nil {
		return SignedIn{}, err
	}
	if !ok || member != attempt.Member || session != attempt.Session {
		return SignedIn{}, fail(CodeAttemptMismatch, errors.New("the session that started the re-authentication is not the one completing it"))
	}
	err = h.d.Tx.Within(ctx, func(ctx context.Context) error {
		// The order a sign-in takes: the settings, then the provider. The
		// member comes before the identity, as linking takes them; a sign-in
		// takes them the other way round, but holds the provider meanwhile.
		if holdErr := h.d.Members.HoldAuthSettings(ctx); holdErr != nil {
			return holdErr
		}
		held, lockErr := lockProvider(ctx, h.d.Providers, p.Slug)
		if lockErr != nil {
			return lockErr
		}
		if !held.Enabled {
			return errors.New("the provider was disabled meanwhile")
		}
		m, found, lockErr := h.d.Members.LockMember(ctx, member)
		if lockErr != nil {
			return lockErr
		}
		if !found {
			return errors.New("the member who started the re-authentication is gone")
		}
		linked, lookupErr := h.d.Identities.IdentityBySubject(ctx, p.ID, attempt.Claims.Subject)
		if errors.Is(lookupErr, ErrNotFound) || (lookupErr == nil && linked.Member != member) {
			return fail(CodeAttemptMismatch, errors.New("the person at the provider is not the member signed in"))
		}
		if lookupErr != nil {
			return lookupErr
		}
		if groupErr := refuseOutsideGroups(held, *attempt.Claims); groupErr != nil {
			return groupErr
		}
		return h.d.Members.Reauthenticate(ctx, Reauthentication{
			Member: m, Session: session, Kind: p.Kind, Provider: p.Slug, RequestID: cmd.RequestID,
		})
	})
	var failure *SignInFailure
	switch {
	case errors.As(err, &failure):
		return SignedIn{}, err
	case err != nil:
		return SignedIn{}, fail(CodeSSOFailed, err)
	}
	return SignedIn{Kind: p.Kind, ReturnTo: attempt.ReturnTo, Reauthenticated: true}, nil
}
