package access

import (
	"context"
	"errors"
	"net/netip"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
)

// PasskeyMailData is what the passkey_added and passkey_removed mails'
// templates read.
type PasskeyMailData struct {
	// Names are the passkeys', at least one.
	Names []string
	// At is when it happened.
	At time.Time
	// Address is the one the member's browser came from, "" when an instance
	// admin removed the passkeys: where they work from is not the member's to
	// know.
	Address string
}

// PasskeyMailer mails a member whenever a passkey is added to their account
// or removed from it, so one they did not expect is noticed. The mail leaves
// once the change has committed, and nothing that happens to it undoes the
// change.
type PasskeyMailer struct {
	postman *Postman
	smtp    SMTPReader
}

// NewPasskeyMailer returns the mailer.
func NewPasskeyMailer(postman *Postman, smtp SMTPReader) *PasskeyMailer {
	return &PasskeyMailer{postman: postman, smtp: smtp}
}

// added queues the mail that p was registered on m's account from address.
func (pm *PasskeyMailer) added(ctx context.Context, m access.Member, p access.Passkey, address netip.Addr, requestID string) error {
	return pm.queue(ctx, access.MailPasskeyAdded, m, []access.Passkey{p}, address.String(), requestID)
}

// removed queues the mail that passkeys were removed from m's account, by
// themself from address when own is set and by an instance admin otherwise.
func (pm *PasskeyMailer) removed(ctx context.Context, m access.Member, passkeys []access.Passkey, own bool, address netip.Addr, requestID string) error {
	from := ""
	if own {
		from = address.String()
	}
	return pm.queue(ctx, access.MailPasskeyRemoved, m, passkeys, from, requestID)
}

// queue queues the mail of kind about passkeys of m, in their language else
// the instance's. It queues nothing while the instance has no SMTP server.
func (pm *PasskeyMailer) queue(ctx context.Context, kind access.MailKind, m access.Member, passkeys []access.Passkey, address, requestID string) error {
	if _, err := pm.smtp.SMTPSettings(ctx); errors.Is(err, ErrSMTPNotConfigured) {
		return nil
	} else if err != nil {
		return err
	}
	names := make([]string, len(passkeys))
	for i, p := range passkeys {
		names[i] = p.Name
	}
	at := pm.postman.d.Clock.Now()
	pm.postman.Queue(ctx, Mail{
		Kind: kind, To: MailRecipient{Name: mailName(m.DisplayName), Email: m.Email}, Locale: pm.postman.Locale(m.Locale),
		Data: PasskeyMailData{Names: names, At: at, Address: address}, RequestID: requestID, At: at,
	})
	return nil
}
