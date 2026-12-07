package testkit

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"testing"

	"github.com/fxamacker/cbor/v2"
)

// Authenticator creates and uses passkeys as a browser and the device behind
// it do, so a test registers one and proves who a member is with it through
// the generated client. Its fields are what a device reports of itself, or
// what a hostile one claims; a test changes them between uses.
type Authenticator struct {
	// Origin is the address of the page that asks.
	Origin string
	// RPID, when not "", is the relying party the device answers for, instead
	// of the one the options name.
	RPID string
	// UserVerified is whether the device verified who uses it, by a
	// fingerprint, a face or a PIN.
	UserVerified bool
	// BackupEligible is whether its passkeys may be synced, BackedUp whether
	// they are.
	BackupEligible bool
	BackedUp       bool
	// SignCount is how many signatures the device counted; a Counting one
	// adds one before each answer.
	SignCount uint32
	Counting  bool
	// Transports are the ways the browser says it reaches the device; "internal"
	// when nil.
	Transports []string

	keys []passkeyKey
}

// passkeyKey is a passkey on the device: its private key, and the user handle
// it was created for.
type passkeyKey struct {
	id         []byte
	userHandle []byte
	key        *ecdsa.PrivateKey
}

// NewSyncedAuthenticator returns a password manager's authenticator used on a
// page of origin: it verifies its user, syncs its passkeys and counts no
// signatures.
func NewSyncedAuthenticator(origin string) *Authenticator {
	return &Authenticator{Origin: origin, UserVerified: true, BackupEligible: true, BackedUp: true}
}

// NewSecurityKey returns a security key used on a page of origin: it verifies
// its user, keeps its passkeys to itself and counts its signatures.
func NewSecurityKey(origin string) *Authenticator {
	return &Authenticator{Origin: origin, UserVerified: true, Counting: true}
}

// passkeyOptions is what the device reads of creation and request options.
type passkeyOptions struct {
	Challenge string `json:"challenge"`
	RPID      string `json:"rpId"`
	RP        struct {
		ID string `json:"id"`
	} `json:"rp"`
	User struct {
		ID string `json:"id"`
	} `json:"user"`
	AllowCredentials []struct {
		ID string `json:"id"`
	} `json:"allowCredentials"`
}

func readPasskeyOptions(t testing.TB, options []byte) passkeyOptions {
	t.Helper()
	var o passkeyOptions
	if err := json.Unmarshal(options, &o); err != nil {
		t.Fatalf("the options are not JSON: %v: %s", err, options)
	}
	return o
}

// Create creates a passkey with options, as navigator.credentials.create()
// does, and returns the credential as its toJSON() writes it.
func (a *Authenticator) Create(t testing.TB, options []byte) json.RawMessage {
	t.Helper()
	o := readPasskeyOptions(t, options)
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	p := passkeyKey{id: []byte(rand.Text()), userHandle: unbase64(t, o.User.ID), key: key}
	a.keys = append(a.keys, p)

	point, err := key.PublicKey.Bytes() // 0x04, x, y
	if err != nil {
		t.Fatal(err)
	}
	cose := encodeCBOR(t, map[int]any{1: 2, 3: -7, -1: 1, -2: point[1:33], -3: point[33:]})
	const attestedCredential = 0x40
	authData := a.authenticatorData(o.RP.ID, attestedCredential)
	authData = append(authData, make([]byte, 16)...)                      // no AAGUID
	authData = binary.BigEndian.AppendUint16(authData, uint16(len(p.id))) //nolint:gosec // rand.Text is 26 bytes
	authData = append(append(authData, p.id...), cose...)
	transports := a.Transports
	if transports == nil {
		transports = []string{"internal"}
	}
	return a.credential(t, p, map[string]any{
		"clientDataJSON":    base64.RawURLEncoding.EncodeToString(a.clientData(t, "webauthn.create", o.Challenge)),
		"attestationObject": base64.RawURLEncoding.EncodeToString(encodeCBOR(t, map[string]any{"fmt": "none", "attStmt": map[string]any{}, "authData": authData})),
		"transports":        transports,
	})
}

// Get answers options with the first passkey of the device they allow, as
// navigator.credentials.get() does, and returns the credential as its
// toJSON() writes it. It fails the test when the device holds none of them.
func (a *Authenticator) Get(t testing.TB, options []byte) json.RawMessage {
	t.Helper()
	o := readPasskeyOptions(t, options)
	for _, p := range a.keys {
		allowed := len(o.AllowCredentials) == 0
		for _, c := range o.AllowCredentials {
			allowed = allowed || bytes.Equal(unbase64(t, c.ID), p.id)
		}
		if allowed {
			return a.assert(t, p, o)
		}
	}
	t.Fatalf("the device holds none of the passkeys the options allow: %s", options)
	return nil
}

// GetUnasked answers options with the latest passkey of the device whether or
// not they allow it, as no browser does.
func (a *Authenticator) GetUnasked(t testing.TB, options []byte) json.RawMessage {
	t.Helper()
	return a.assert(t, a.keys[len(a.keys)-1], readPasskeyOptions(t, options))
}

func (a *Authenticator) assert(t testing.TB, p passkeyKey, o passkeyOptions) json.RawMessage {
	t.Helper()
	authData, clientData := a.authenticatorData(o.RPID, 0), a.clientData(t, "webauthn.get", o.Challenge)
	clientHash := sha256.Sum256(clientData)
	signed := sha256.Sum256(append(bytes.Clone(authData), clientHash[:]...))
	signature, err := ecdsa.SignASN1(rand.Reader, p.key, signed[:])
	if err != nil {
		t.Fatal(err)
	}
	return a.credential(t, p, map[string]any{
		"clientDataJSON":    base64.RawURLEncoding.EncodeToString(clientData),
		"authenticatorData": base64.RawURLEncoding.EncodeToString(authData),
		"signature":         base64.RawURLEncoding.EncodeToString(signature),
		"userHandle":        base64.RawURLEncoding.EncodeToString(p.userHandle),
	})
}

// authenticatorData is what the device signs of itself: the relying party,
// its flags with more added, and its count.
func (a *Authenticator) authenticatorData(rpID string, more byte) []byte {
	if a.RPID != "" {
		rpID = a.RPID
	}
	if a.Counting {
		a.SignCount++
	}
	const userPresent, userVerified, backupEligible, backedUp = 0x01, 0x04, 0x08, 0x10
	flags := userPresent | more
	if a.UserVerified {
		flags |= userVerified
	}
	if a.BackupEligible {
		flags |= backupEligible
	}
	if a.BackedUp {
		flags |= backedUp
	}
	hash := sha256.Sum256([]byte(rpID))
	return binary.BigEndian.AppendUint32(append(hash[:], flags), a.SignCount)
}

// clientData is what the browser says of the page that asks.
func (a *Authenticator) clientData(t testing.TB, ceremony, challenge string) []byte {
	t.Helper()
	b, err := json.Marshal(map[string]any{"type": ceremony, "challenge": challenge, "origin": a.Origin, "crossOrigin": false})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func (a *Authenticator) credential(t testing.TB, p passkeyKey, response map[string]any) json.RawMessage {
	t.Helper()
	credentialID := base64.RawURLEncoding.EncodeToString(p.id)
	b, err := json.Marshal(map[string]any{
		"id": credentialID, "rawId": credentialID, "type": "public-key", "authenticatorAttachment": "platform",
		"clientExtensionResults": map[string]any{}, "response": response,
	})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func encodeCBOR(t testing.TB, v any) []byte {
	t.Helper()
	mode, err := cbor.CTAP2EncOptions().EncMode()
	if err != nil {
		t.Fatal(err)
	}
	b, err := mode.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func unbase64(t testing.TB, s string) []byte {
	t.Helper()
	b, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		t.Fatalf("%q is not base64url: %v", s, err)
	}
	return b
}
