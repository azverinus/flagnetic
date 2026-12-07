package access

import (
	"context"
	"encoding/json"
	"net/netip"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// InvitationPasskeyDeps are what accepting an invitation by creating a
// passkey works with: what accepting one takes, and what registering a
// passkey does.
type InvitationPasskeyDeps struct {
	Accept   AcceptInvitationDeps
	Passkeys PasskeyDeps
}

// BeginInvitationPasskey begins accepting an invitation by creating a
// passkey.
type BeginInvitationPasskey struct{ d InvitationPasskeyDeps }

// NewBeginInvitationPasskey returns the handler.
func NewBeginInvitationPasskey(d InvitationPasskeyDeps) *BeginInvitationPasskey {
	return &BeginInvitationPasskey{d: d}
}

// Handle begins a ceremony the browser of the person invited creates a
// passkey in. A secret that opens no invitation is invitation_gone, and an
// email the settings refuse a passkey is refused as accepting would be,
// before a device creates one the instance would not take.
func (h *BeginInvitationPasskey) Handle(ctx context.Context, s secret.String) (PasskeyCeremony, error) {
	if err := h.d.Passkeys.WebAuthn.Available(); err != nil {
		return PasskeyCeremony{}, err
	}
	_, invited, err := openInvitation(ctx, h.d.Accept.Store, s, h.d.Accept.Clock.Now())
	if err != nil {
		return PasskeyCeremony{}, err
	}
	if err := h.d.refusal(ctx, invited); err != nil {
		return PasskeyCeremony{}, err
	}
	// The device labels the passkey with the email it is told. Whoever opens
	// the link sees it masked until they accept, so the label is masked too.
	invited.Email = access.MaskEmail(invited.Email)
	return h.d.Passkeys.beginCreation(ctx, access.CeremonyInvitation, invited)
}

// refusal returns why the settings in force refuse invited a passkey to
// accept with, nil when they do not.
func (d InvitationPasskeyDeps) refusal(ctx context.Context, invited access.Member) error {
	settings, err := d.Accept.Settings.AuthSettings(ctx)
	if err != nil {
		return err
	}
	return settings.InvitationPasskeyRefusal(invited.Email)
}

// AcceptInvitationWithPasskey lets an invited person join with a passkey and
// no password, and signs them in.
type AcceptInvitationWithPasskey struct{ d InvitationPasskeyDeps }

// NewAcceptInvitationWithPasskey returns the handler.
func NewAcceptInvitationWithPasskey(d InvitationPasskeyDeps) *AcceptInvitationWithPasskey {
	return &AcceptInvitationWithPasskey{d: d}
}

// AcceptInvitationWithPasskeyCommand is the answer of an authenticator to the
// ceremony the browser of the person invited began.
type AcceptInvitationWithPasskeyCommand struct {
	Secret secret.String
	// Cookie is the ceremony cookie the browser sent, "" for none.
	Cookie     string
	Credential json.RawMessage
	// Name is the passkey's, nil to name it after the platform UserAgent
	// names.
	Name *string
	// ClientIP and UserAgent describe the device signing in.
	ClientIP  netip.Addr
	UserAgent string
	RequestID string
}

// Handle registers the passkey the answer proves, makes the member active,
// consumes their invitations, makes the grant theirs carries and opens a
// session, as accepting with a password does and counted against the source
// as it is. It records member.invitation_accepted and auth.signed_in with the
// method passkey, and passkey.registered, and mails the member of the passkey.
// The name is judged before the ceremony is used up. Whatever is refused
// leaves the invitation open.
func (h *AcceptInvitationWithPasskey) Handle(ctx context.Context, cmd AcceptInvitationWithPasskeyCommand) (SignInResult, error) {
	if err := h.d.Passkeys.WebAuthn.Available(); err != nil {
		return SignInResult{}, err
	}
	return h.d.Accept.attempt(ctx, cmd.Secret, invitationDevice{ClientIP: cmd.ClientIP, UserAgent: cmd.UserAgent, RequestID: cmd.RequestID},
		func(invited access.Member) (invitationProof, error) { return h.prove(ctx, cmd, invited) })
}

// prove verifies the passkey created for invited and returns it as what they
// accept with.
func (h *AcceptInvitationWithPasskey) prove(ctx context.Context, cmd AcceptInvitationWithPasskeyCommand, invited access.Member) (invitationProof, error) {
	if err := h.d.refusal(ctx, invited); err != nil {
		return invitationProof{}, err
	}
	name, err := access.NewPasskeyName(cmd.Name, cmd.UserAgent)
	if err != nil {
		return invitationProof{}, err
	}
	passkey, err := h.d.Passkeys.created(ctx, access.CeremonyInvitation, invited, cmd.Cookie, cmd.Credential, name, h.d.Accept.Clock.Now())
	if err != nil {
		return invitationProof{}, err
	}
	return invitationProof{
		method: access.SignInPasskey, refusal: access.AuthSettings.InvitationPasskeyRefusal,
		store: func(ctx context.Context, joined access.Member, _ time.Time) ([]governance.Record, error) {
			record, err := h.d.Passkeys.add(ctx, joined, passkey, cmd.ClientIP, cmd.RequestID)
			return []governance.Record{record}, err
		},
	}, nil
}
