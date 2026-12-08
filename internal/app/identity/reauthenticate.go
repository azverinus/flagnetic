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

// holdProvider holds, until the unit of work ends, the provider an attempt with
// intent completes through, and returns it as it is then, so one that waited
// for an edit is held to it; an error when it no longer takes such an attempt,
// since it was disabled or its experimental feature switched off meanwhile:
// either ends the sessions opened through it, and none may open after. The settings are held first, the
// provider next. A link and a re-authentication then take the member before
// the identity; a sign-in takes those two the other way round, but holds the
// provider meanwhile.
func (h *CompleteSignIn) holdProvider(ctx context.Context, slug string, intent identity.Intent) (identity.Provider, error) {
	on, err := h.d.Members.HoldAuthSettings(ctx)
	if err != nil {
		return identity.Provider{}, err
	}
	held, err := lockProvider(ctx, h.d.Providers, slug)
	if err == nil && !held.Takes(intent, on) {
		err = errors.New("the provider was disabled, or its experimental feature switched off, meanwhile")
	}
	return held, err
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
		held, holdErr := h.holdProvider(ctx, p.Slug, attempt.Intent)
		if holdErr != nil {
			return holdErr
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
		// Recording the proof judges the enforcement too, but after the groups,
		// and joining one would not help a member whose email's domain is
		// enforced to another provider.
		if enforcedErr := refuseEnforced(ctx, h.d.Members, held, m.Email); enforcedErr != nil {
			return enforcedErr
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
