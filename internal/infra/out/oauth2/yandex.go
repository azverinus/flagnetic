package oauth2

import "github.com/azverinus/flagnetic/internal/domain/identity"

// yandexAccount returns claims, read of info, as Yandex ID means them, and the
// addresses of the account: the default one and those beside it. Yandex ID
// says of none whether it was confirmed, and may let a person enter one that
// is not theirs, so none is verified. It knows no groups, whatever info holds.
func yandexAccount(info map[string]any, claims identity.VerifiedClaims) (identity.VerifiedClaims, []identity.Address) {
	addresses := []identity.Address{{Email: claims.Email, Primary: true}}
	emails, _ := info["emails"].([]any)
	for _, e := range emails {
		if email, ok := e.(string); ok {
			addresses = append(addresses, identity.Address{Email: email})
		}
	}
	claims.Groups, claims.HasGroups = nil, false
	return claims, addresses
}
