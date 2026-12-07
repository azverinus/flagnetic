package secret

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strings"
)

// Purpose names what a sealed value is for. Each purpose seals under a key
// of its own, so a value sealed for one purpose never opens as another.
type Purpose string

// The purposes values are sealed for.
const (
	// PurposeCanary seals the canary.
	PurposeCanary Purpose = "canary"
	// PurposeWebhookSecret seals the secrets signing webhook calls.
	PurposeWebhookSecret Purpose = "webhook secret"
	// PurposeSinkClickHousePassword seals the password of a ClickHouse sink.
	PurposeSinkClickHousePassword Purpose = "sink_clickhouse_password"
	// PurposeSinkObjectStorageSecret seals the secret access key of an
	// object storage sink.
	PurposeSinkObjectStorageSecret Purpose = "sink_object_storage_secret"
	// PurposeSinkWebhookSecret seals the secret signing a webhook sink's
	// calls.
	PurposeSinkWebhookSecret Purpose = "sink_webhook_secret" //nolint:gosec // a label, not a credential
	// PurposeOIDCClientSecret seals the client secrets of OIDC auth providers.
	PurposeOIDCClientSecret Purpose = "oidc client secret" //nolint:gosec // a label, not a credential
	// PurposeOAuth2ClientSecret seals the client secrets of OAuth2 auth
	// providers.
	PurposeOAuth2ClientSecret Purpose = "oauth2 client secret" //nolint:gosec // a label, not a credential
	// PurposeSMTPPassword seals the password the instance authenticates to
	// its SMTP server with.
	PurposeSMTPPassword Purpose = "smtp password"
	// PurposeSCIMToken seals the hashes of SCIM tokens, which are compared by
	// opening each one rather than found by an index.
	PurposeSCIMToken Purpose = "scim token" //nolint:gosec // a label, not a credential
	// PurposeSAMLSPKey seals the private keys the instance presents to SAML
	// identity providers.
	PurposeSAMLSPKey Purpose = "saml sp key"
)

// Use names a key derived from the secret key for something other than
// sealing.
type Use string

// UseSessionCookie keys the HMAC signing session cookies.
const UseSessionCookie Use = "session cookie"

// Binding names the row a sealed value belongs to, so a sealed value copied
// into another row, by whoever can write the database, does not open there.
type Binding string

// Row returns the binding of the row of table with identifier id.
func Row(table, id string) Binding { return Binding(table + "/" + id) }

// Sealed values begin with the version of their format, so values sealed
// under a later scheme or key can sit beside these and be told apart. Both
// versions seal under the same keys; version 2 also authenticates the
// binding of the row, which version 1 values, sealed before rows were bound,
// do not carry. A version 1 value opens whatever binding is given, and is
// sealed in version 2 the next time its row is written.
const (
	legacyVersion = "v1"
	sealVersion   = "v2"
	// keyLabel is part of what each purpose's key is derived from. It is the
	// label version 1 used and stays, so that both versions open under one key.
	keyLabel = "v1"
)

// canaryBinding is the binding of the canary, which belongs to no row.
const canaryBinding Binding = "canary"

// canaryLength is the size of the canary's random plaintext.
const canaryLength = 32

// ErrCannotOpen is every failure to open a sealed value alike: another key,
// another purpose, a tampered value or no sealed value at all, since telling
// them apart would help whoever tampers.
var ErrCannotOpen = errors.New("the sealed value cannot be opened")

// ErrSecretKeyChanged is a secret key that does not open the canary the
// instance stored: not the key the instance was set up with.
var ErrSecretKeyChanged = errors.New("FLAGNETIC_SECRET_KEY does not open this instance's canary: " +
	"it is not the key the instance was set up with, and what the instance sealed cannot be read without that key; " +
	"start with the original key")

// MinKeyLength is the fewest bytes a secret key may have. Every key the
// keyring uses is derived from the secret key, and derivation adds no
// strength: a short key would make sealed secrets and session signatures
// guessable.
const MinKeyLength = 32

// Keyring seals and opens values, and derives keys, under the instance's
// secret key.
type Keyring struct {
	secretKey String
}

// NewKeyring returns the keyring of secretKey.
func NewKeyring(secretKey String) *Keyring { return &Keyring{secretKey: secretKey} }

// derive returns a 32-byte key for label by HKDF-SHA256 from the secret key.
func (k *Keyring) derive(label string) []byte {
	key, err := hkdf.Key(sha256.New, []byte(k.secretKey.Reveal()), nil, label, 32)
	if err != nil {
		panic("secret: deriving a key: " + err.Error()) // only a length beyond 8160 bytes fails
	}
	return key
}

// Key returns the key derived for use, the same for the same secret key.
func (k *Keyring) Key(use Use) []byte { return k.derive("flagnetic " + string(use)) }

func (k *Keyring) aead(purpose Purpose) cipher.AEAD {
	block, err := aes.NewCipher(k.derive("flagnetic secret " + keyLabel + " " + string(purpose)))
	if err != nil {
		panic("secret: " + err.Error()) // a 32-byte key is always valid
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		panic("secret: " + err.Error()) // AES has the block size GCM needs
	}
	return gcm
}

// Seal encrypts plaintext for purpose with AES-256-GCM under a fresh random
// nonce, authenticating binding with it, and returns "v2:" and the base64url
// of the nonce and the ciphertext.
func (k *Keyring) Seal(purpose Purpose, plaintext []byte, binding Binding) (string, error) {
	gcm := k.aead(purpose)
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	return sealVersion + ":" + base64.RawURLEncoding.EncodeToString(gcm.Seal(nonce, nonce, plaintext, []byte(binding))), nil
}

// Open returns the plaintext of a value sealed for purpose and binding, or
// ErrCannotOpen. A value in the version before rows were bound opens whatever
// the binding.
func (k *Keyring) Open(purpose Purpose, sealed string, binding Binding) ([]byte, error) {
	var aad []byte
	body, ok := strings.CutPrefix(sealed, sealVersion+":")
	if ok {
		aad = []byte(binding)
	} else if body, ok = strings.CutPrefix(sealed, legacyVersion+":"); !ok {
		return nil, ErrCannotOpen
	}
	raw, err := base64.RawURLEncoding.DecodeString(body)
	gcm := k.aead(purpose)
	if err != nil || len(raw) < gcm.NonceSize() {
		return nil, ErrCannotOpen
	}
	plaintext, err := gcm.Open(nil, raw[:gcm.NonceSize()], raw[gcm.NonceSize():], aad)
	if err != nil {
		return nil, ErrCannotOpen
	}
	return plaintext, nil
}

// Rebind returns sealed bound to binding: a value sealed before rows were
// bound is opened and sealed again for binding, so that the write of its row
// leaves it bound. A value already bound, an empty one and one that does not
// open are returned as they are: rebinding never makes an unrelated write of
// the row fail over a value that only its own use can judge.
func (k *Keyring) Rebind(purpose Purpose, sealed string, binding Binding) (string, error) {
	if !strings.HasPrefix(sealed, legacyVersion+":") {
		return sealed, nil
	}
	plaintext, err := k.Open(purpose, sealed, binding)
	if err != nil {
		// It stays as stored, to fail where it is used.
		return sealed, nil
	}
	return k.Seal(purpose, plaintext, binding)
}

// NewCanary returns a new canary: random bytes sealed under the secret key,
// stored once by the instance and opened on every start.
func (k *Keyring) NewCanary() (string, error) {
	b := make([]byte, canaryLength)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return k.Seal(PurposeCanary, b, canaryBinding)
}

// CheckCanary returns ErrSecretKeyChanged unless the secret key opens
// canary.
func (k *Keyring) CheckCanary(canary string) error {
	if _, err := k.Open(PurposeCanary, canary, canaryBinding); err != nil {
		return ErrSecretKeyChanged
	}
	return nil
}
