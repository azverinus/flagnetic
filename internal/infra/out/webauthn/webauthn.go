// Package webauthn creates and verifies passkeys with browsers and
// authenticators by the WebAuthn protocol, on go-webauthn.
package webauthn

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	"github.com/azverinus/flagnetic/internal/domain/access"
)

// relyingPartyName is what an authenticator shows as the site a passkey is
// for, beside its domain.
const relyingPartyName = "Flagnetic"

// transports are the ways to reach an authenticator the protocol names. A
// browser reports them outside what the authenticator signs, so anything else
// it says is not kept: they only hint where to look for the passkey.
var transports = []protocol.AuthenticatorTransport{
	protocol.USB, protocol.NFC, protocol.BLE, protocol.SmartCard, protocol.Hybrid, protocol.Internal,
}

// Service speaks WebAuthn for the instance at one public address: its host is
// the relying party every passkey is bound to, and its origin the only one a
// browser may answer from.
type Service struct {
	// lib is nil while no passkey can be bound to the instance's address.
	lib *webauthn.WebAuthn
}

var _ appaccess.WebAuthn = (*Service)(nil)

// New returns the service of the instance whose public address is base, nil
// when it is not known. Without one, or at one whose host is no domain name,
// such as an IP address or a name of one label other than localhost, no
// passkey is bound, and the service refuses every operation.
func New(base *url.URL) *Service {
	if base == nil {
		return &Service{}
	}
	// A browser writes a host in lower case and an authenticator signs the
	// hash of it, so an address configured in another case would match none.
	rpID := strings.ToLower(base.Hostname())
	if protocol.ValidateRPID(rpID) != nil {
		return &Service{}
	}
	required := true
	timeout := webauthn.TimeoutConfig{Timeout: access.CeremonyLifetime, TimeoutUVD: access.CeremonyLifetime}
	lib, err := webauthn.New(&webauthn.Config{
		RPID:          rpID,
		RPDisplayName: relyingPartyName,
		RPOrigins:     []string{base.Scheme + "://" + base.Host},
		// Which authenticator a member uses is theirs to choose, so no proof of
		// its make is asked for.
		AttestationPreference: protocol.PreferNoAttestation,
		// A passkey signs in on its own: the authenticator keeps it with the
		// member it is for, and verifies who uses it.
		AuthenticatorSelection: protocol.AuthenticatorSelection{
			ResidentKey: protocol.ResidentKeyRequirementRequired, RequireResidentKey: &required,
			UserVerification: protocol.VerificationRequired,
		},
		// Some password managers answer with extensions nobody asked for;
		// nothing here reads them.
		ExtensionsUnsolicitedOutputPolicy: protocol.UnsolicitedOutputPolicyIgnore,
		Timeouts:                          webauthn.TimeoutsConfig{Login: timeout, Registration: timeout},
	})
	if err != nil {
		// The configuration is fixed but for the address judged above.
		panic("webauthn: " + err.Error())
	}
	return &Service{lib: lib}
}

// Available refuses an instance whose address binds no passkey.
func (s *Service) Available() error {
	if s.lib == nil {
		return access.ErrPasskeysUnavailable
	}
	return nil
}

// CreationOptions returns the options to create a passkey of m with.
func (s *Service) CreationOptions(m access.Member, challenge []byte, held []access.Passkey) (json.RawMessage, error) {
	if err := s.Available(); err != nil {
		return nil, err
	}
	u := user{m, held}
	creation, _, err := s.lib.BeginRegistration(u,
		webauthn.WithExclusions(webauthn.Credentials(u.WebAuthnCredentials()).CredentialDescriptors()),
		func(o *protocol.PublicKeyCredentialCreationOptions) error {
			o.Challenge = challenge
			return nil
		})
	if err != nil {
		return nil, fmt.Errorf("making the options to create a passkey: %w", err)
	}
	return json.Marshal(creation.Response)
}

// VerifyCreation returns the credential an authenticator created for m.
func (s *Service) VerifyCreation(m access.Member, challenge []byte, credential json.RawMessage) (access.PasskeyCredential, error) {
	if err := s.Available(); err != nil {
		return access.PasskeyCredential{}, err
	}
	parsed, err := protocol.ParseCredentialCreationResponseBytes(credential)
	if err != nil {
		return access.PasskeyCredential{}, refused(err)
	}
	u := user{m, nil}
	session := s.session(u, challenge)
	session.CredParams = webauthn.CredentialParametersDefault()
	c, err := s.lib.CreateCredential(u, session, parsed)
	if err != nil {
		return access.PasskeyCredential{}, refused(err)
	}
	out := access.PasskeyCredential{
		CredentialID: c.ID, PublicKey: c.PublicKey, SignCount: c.Authenticator.SignCount,
		BackupEligible: c.Flags.BackupEligible, BackedUp: c.Flags.BackupState,
	}
	copy(out.AAGUID[:], c.Authenticator.AAGUID)
	for _, t := range transports {
		if slices.Contains(c.Transport, t) {
			out.Transports = append(out.Transports, string(t))
		}
	}
	return out, nil
}

// RequestOptions returns the options to use one of held with.
func (s *Service) RequestOptions(m access.Member, challenge []byte, held []access.Passkey) (json.RawMessage, error) {
	if err := s.Available(); err != nil {
		return nil, err
	}
	assertion, _, err := s.lib.BeginLogin(user{m, held}, webauthn.WithChallenge(challenge))
	if err != nil {
		return nil, fmt.Errorf("making the options to use a passkey: %w", err)
	}
	return json.Marshal(assertion.Response)
}

// VerifyAssertion returns the use of one of held that answers challenge.
// Whether its signature count grew is the domain's to judge.
func (s *Service) VerifyAssertion(m access.Member, challenge []byte, held []access.Passkey, credential json.RawMessage) (access.PasskeyAssertion, error) {
	if err := s.Available(); err != nil {
		return access.PasskeyAssertion{}, err
	}
	parsed, err := protocol.ParseCredentialRequestResponseBytes(credential)
	if err != nil {
		return access.PasskeyAssertion{}, refused(err)
	}
	u := user{m, held}
	c, err := s.lib.ValidateLogin(u, s.session(u, challenge), parsed)
	if err != nil {
		return access.PasskeyAssertion{}, refused(err)
	}
	return access.PasskeyAssertion{
		CredentialID: c.ID, SignCount: parsed.Response.AuthenticatorData.Counter, BackedUp: c.Flags.BackupState,
	}, nil
}

// DiscoveryOptions returns the options to use any passkey of the instance
// with.
func (s *Service) DiscoveryOptions(challenge []byte) (json.RawMessage, error) {
	if err := s.Available(); err != nil {
		return nil, err
	}
	assertion, _, err := s.lib.BeginDiscoverableLogin(webauthn.WithChallenge(challenge))
	if err != nil {
		return nil, fmt.Errorf("making the options to find a passkey: %w", err)
	}
	return json.Marshal(assertion.Response)
}

// DiscoveredCredential returns the identifier of the credential an answer to
// DiscoveryOptions was given with.
func (s *Service) DiscoveredCredential(credential json.RawMessage) ([]byte, error) {
	if err := s.Available(); err != nil {
		return nil, err
	}
	parsed, err := protocol.ParseCredentialRequestResponseBytes(credential)
	if err != nil {
		return nil, refused(err)
	}
	if len(parsed.Response.UserHandle) == 0 {
		return nil, refused(errNoUserHandle)
	}
	return parsed.RawID, nil
}

// errNoUserHandle refuses an answer that leaves out whose passkey it is. The
// protocol has a discoverable credential name its user, and VerifyAssertion
// holds the name against the member who registered it.
var errNoUserHandle = errors.New("the answer names no user")

// session returns what the library checks an answer to challenge against. It
// carries no expiry: the ceremony's own, on the application's clock, was
// judged when it was taken.
func (s *Service) session(u user, challenge []byte) webauthn.SessionData {
	return webauthn.SessionData{
		Challenge: base64.RawURLEncoding.EncodeToString(challenge), RelyingPartyID: s.lib.Config.RPID, UserID: u.WebAuthnID(),
		UserVerification: protocol.VerificationRequired,
	}
}

// refused wraps the library's reason for refusing an answer, which goes to
// the log alone.
func refused(err error) error {
	return fmt.Errorf("%w: %w", appaccess.ErrPasskeyRefused, protocolReason{err})
}

// protocolReason is an error of the library with the detail its message
// leaves out.
type protocolReason struct{ error }

func (r protocolReason) Error() string {
	if e, ok := r.error.(*protocol.Error); ok && e.DevInfo != "" { //nolint:errorlint // the library returns its error bare
		return e.Details + ": " + e.DevInfo
	}
	return r.error.Error()
}

// user is a member as the library reads them, with the passkeys they hold.
type user struct {
	member access.Member
	held   []access.Passkey
}

// WebAuthnID returns the user handle an authenticator keeps with a passkey:
// the member's identifier, which never changes and tells nothing about them.
func (u user) WebAuthnID() []byte {
	b := u.member.ID.Bytes()
	return b[:]
}

// WebAuthnName returns the member's email, which tells members apart when an
// authenticator holds passkeys of several.
func (u user) WebAuthnName() string { return u.member.Email }

// WebAuthnDisplayName returns the member's display name.
func (u user) WebAuthnDisplayName() string { return u.member.DisplayName }

// WebAuthnCredentials returns the passkeys held.
func (u user) WebAuthnCredentials() []webauthn.Credential {
	out := make([]webauthn.Credential, len(u.held))
	for i, p := range u.held {
		out[i] = webauthn.Credential{
			ID: p.CredentialID, PublicKey: p.PublicKey,
			Flags:         webauthn.CredentialFlags{BackupEligible: p.BackupEligible, BackupState: p.BackedUp},
			Authenticator: webauthn.Authenticator{AAGUID: p.AAGUID[:], SignCount: p.SignCount},
		}
		for _, t := range p.Transports {
			out[i].Transport = append(out[i].Transport, protocol.AuthenticatorTransport(t))
		}
	}
	return out
}
