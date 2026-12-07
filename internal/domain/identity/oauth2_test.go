package identity_test

import (
	"slices"
	"strings"
	"testing"

	"github.com/azverinus/flagnetic/internal/domain/identity"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

func oauth2Input() identity.ProviderInput {
	return identity.ProviderInput{
		Slug: "forge", Kind: identity.KindOAuth2, DisplayName: "Code forge", Domains: []string{"example.com"},
		OAuth2: identity.OAuth2Input{
			AuthorizationURL: new("https://forge.example.com/authorize"), TokenURL: new("https://forge.example.com/token"),
			UserInfoURL: new("https://api.forge.example.com/user"), ClientID: new("flagnetic"),
			ClientSecret: new(secret.New("s3cret-value")), RequireVerifiedEmail: true,
		},
	}
}

func TestAnOAuth2ProviderIsADraftUntilItsEndpointsAndClientAreGiven(t *testing.T) {
	p := draft(t, identity.ProviderInput{Slug: "forge", Kind: identity.KindOAuth2, DisplayName: "Code forge"})
	want := []string{"authorization_url", "token_url", "userinfo_url", "client_id", "client_secret", "domains"}
	if p.Enabled || !slices.Equal(p.Missing(), want) {
		t.Errorf("created enabled %v, missing %v; want a disabled draft missing %v", p.Enabled, p.Missing(), want)
	}
	if p = draft(t, oauth2Input()); !p.Enabled || !p.Complete() {
		t.Errorf("a complete one is created enabled %v, missing %v", p.Enabled, p.Missing())
	}
}

func TestAnOAuth2ProviderTakesItsDefaults(t *testing.T) {
	p := draft(t, oauth2Input())
	if want := (identity.Claims{Subject: "id", Email: "email", EmailVerified: "email_verified", Name: "name", Groups: "groups"}); p.OAuth2.Claims != want {
		t.Errorf("claims = %+v, want %+v", p.OAuth2.Claims, want)
	}
	if p.OAuth2.Scopes == nil || len(p.OAuth2.Scopes) != 0 {
		t.Errorf("scopes = %#v, want an empty list", p.OAuth2.Scopes)
	}
	if p.Icon != identity.IconKey {
		t.Errorf("icon = %q, want %q", p.Icon, identity.IconKey)
	}
}

func TestAMalformedOAuth2ProviderNamesEveryField(t *testing.T) {
	long := strings.Repeat("c", 257)
	for name, tc := range map[string]struct {
		change   func(*identity.OAuth2Input)
		pointers []string
	}{
		"relative addresses": {func(in *identity.OAuth2Input) {
			in.AuthorizationURL, in.TokenURL, in.UserInfoURL = new("authorize"), new("/token"), new("")
		}, []string{"/authorization_url", "/token_url", "/userinfo_url"}},
		"credentials in an address": {func(in *identity.OAuth2Input) { in.TokenURL = new("https://u:p@forge.example.com/token") }, []string{"/token_url"}},
		"a fragment":                {func(in *identity.OAuth2Input) { in.AuthorizationURL = new("https://forge.example.com/a#b") }, []string{"/authorization_url"}},
		"an empty fragment":         {func(in *identity.OAuth2Input) { in.AuthorizationURL = new("https://forge.example.com/a#") }, []string{"/authorization_url"}},
		"another scheme":            {func(in *identity.OAuth2Input) { in.UserInfoURL = new("ftp://forge.example.com/user") }, []string{"/userinfo_url"}},
		"a blank client":            {func(in *identity.OAuth2Input) { in.ClientID, in.ClientSecret = new(" "), new(secret.New(" ")) }, []string{"/client_id", "/client_secret"}},
		"a scope with a space":      {func(in *identity.OAuth2Input) { in.Scopes = []string{"read user"} }, []string{"/scopes/0"}},
		"claim names over 256 bytes": {func(in *identity.OAuth2Input) {
			in.Claims = &identity.Claims{Subject: long, EmailVerified: long}
		}, []string{"/claims/subject", "/claims/email_verified"}},
	} {
		t.Run(name, func(t *testing.T) {
			in := oauth2Input()
			tc.change(&in.OAuth2)
			code, pointers := problemOf(t, errOf(identity.CheckProviderInput(in)))
			if code != "invalid_auth_provider" || !slices.Equal(pointers, tc.pointers) {
				t.Errorf("refused %s at %v, want invalid_auth_provider at %v", code, pointers, tc.pointers)
			}
		})
	}
}

// The addresses of some providers carry a query, such as the fields a
// user-info request asks for.
func TestAnOAuth2AddressMayCarryAQuery(t *testing.T) {
	in := oauth2Input()
	in.OAuth2.UserInfoURL = new(" https://api.forge.example.com/user?fields=id,email ")
	if p := draft(t, in); p.OAuth2.UserInfoURL != "https://api.forge.example.com/user?fields=id,email" {
		t.Errorf("userinfo_url = %q", p.OAuth2.UserInfoURL)
	}
}

func TestOAuth2AddressesMustBeHTTPSExceptOnALoopbackAddress(t *testing.T) {
	in := oauth2Input()
	in.OAuth2.AuthorizationURL, in.OAuth2.UserInfoURL = new("http://forge.example.com/authorize"), new("http://10.0.0.5/user")
	code, pointers := problemOf(t, errOf(identity.CheckProviderInput(in)))
	if code != "insecure_url" || !slices.Equal(pointers, []string{"/authorization_url", "/userinfo_url"}) {
		t.Errorf("refused %s at %v, want insecure_url at both http addresses", code, pointers)
	}

	in.OAuth2.AuthorizationURL, in.OAuth2.TokenURL, in.OAuth2.UserInfoURL = new("http://localhost:9000/a"), new("http://127.0.0.1:9000/t"), new("http://[::1]:9000/u")
	p := draft(t, in)
	code, pointers = problemOf(t, errOf(p.CheckChange(identity.ProviderChange{
		TokenURL: new("http://forge.example.com/token"), ClientSecret: new(secret.New("again")),
	})))
	if code != "insecure_url" || !slices.Equal(pointers, []string{"/token_url"}) {
		t.Errorf("an edit is refused %s at %v, want insecure_url at /token_url", code, pointers)
	}
}

func TestAnEditOfAnOAuth2ProviderChangesWhatItNames(t *testing.T) {
	p := draft(t, oauth2Input())
	q, err := p.CheckChange(identity.ProviderChange{
		AuthorizationURL: new("https://forge.example.com/v2/authorize"), UserInfoURL: new("https://api.forge.example.com/v2/user"),
		Scopes: &[]string{"read:user", "read:user"}, Claims: &identity.ClaimsChange{Subject: new("uid"), EmailVerified: new("confirmed")},
		RequireVerifiedEmail: new(false),
	})
	if err != nil {
		t.Fatal(err)
	}
	want := *p.OAuth2
	want.AuthorizationURL, want.UserInfoURL = "https://forge.example.com/v2/authorize", "https://api.forge.example.com/v2/user"
	want.Claims.Subject, want.Claims.EmailVerified, want.RequireVerifiedEmail = "uid", "confirmed", false
	got := *q.OAuth2
	if !slices.Equal(got.Scopes, []string{"read:user"}) {
		t.Errorf("scopes = %v", got.Scopes)
	}
	if q.Same(p) {
		t.Error("the edited provider reads as the same")
	}
	got.Scopes, want.Scopes = nil, nil
	if !equalOAuth2(got, want) {
		t.Errorf("edited = %+v, want %+v", got, want)
	}
	if again, err := q.CheckChange(identity.ProviderChange{TokenURL: &q.OAuth2.TokenURL}); err != nil || !again.Same(q) {
		t.Errorf("an edit naming what is stored = %v, want no change", err)
	}
}

func equalOAuth2(a, b identity.OAuth2) bool {
	return a.AuthorizationURL == b.AuthorizationURL && a.TokenURL == b.TokenURL && a.UserInfoURL == b.UserInfoURL &&
		a.ClientID == b.ClientID && a.SealedClientSecret == b.SealedClientSecret && a.Claims == b.Claims &&
		a.RequireVerifiedEmail == b.RequireVerifiedEmail && slices.Equal(a.Scopes, b.Scopes)
}

// The stored secret is sent to the token address as the client it was given
// for, and nowhere else.
func TestMovingTheTokenAddressOrTheClientNeedsTheSecretAgain(t *testing.T) {
	p := draft(t, oauth2Input())
	for name, change := range map[string]identity.ProviderChange{
		"token_url": {TokenURL: new("https://other.example.com/token")}, "client_id": {ClientID: new("other")},
	} {
		code, pointers := problemOf(t, errOf(p.CheckChange(change)))
		if code != "invalid_auth_provider" || !slices.Equal(pointers, []string{"/client_secret"}) {
			t.Errorf("%s: refused %s at %v, want /client_secret asked for", name, code, pointers)
		}
		change.ClientSecret = new(secret.New("again"))
		if _, err := p.CheckChange(change); err != nil {
			t.Errorf("%s with the secret: %v", name, err)
		}
	}
	if _, err := p.CheckChange(identity.ProviderChange{AuthorizationURL: new("https://other.example.com/a")}); err != nil {
		t.Errorf("authorization_url: %v", err)
	}
}

func TestAFieldOfAnotherKindIsRefused(t *testing.T) {
	for kind, foreign := range map[identity.Kind][]string{
		identity.KindOAuth2: {"issuer", "idp_metadata_url", "name_id_format"},
		identity.KindOIDC:   {"authorization_url", "token_url", "userinfo_url", "claims/subject", "claims/email_verified", "sign_requests"},
		identity.KindSAML:   {"authorization_url", "client_id", "claims/subject", "issuer", "require_verified_email"},
	} {
		want := make([]string, len(foreign))
		for i, f := range foreign {
			want[i] = "/" + f
		}
		code, pointers := problemOf(t, identity.ForeignFields(kind, foreign))
		if code != "invalid_auth_provider" || !slices.Equal(pointers, want) {
			t.Errorf("%s: refused %s at %v, want every one of %v", kind, code, pointers, want)
		}
	}
	own := []string{"authorization_url", "token_url", "userinfo_url", "client_id", "client_secret", "scopes", "require_verified_email", "claims/subject", "claims/email_verified"}
	if err := identity.ForeignFields(identity.KindOAuth2, own); err != nil {
		t.Errorf("its own fields: %v", err)
	}
	p := draft(t, validInput())
	code, pointers := problemOf(t, errOf(p.CheckChange(identity.ProviderChange{Claims: &identity.ClaimsChange{Subject: new("uid")}})))
	if code != "invalid_auth_provider" || !slices.Equal(pointers, []string{"/claims/subject"}) {
		t.Errorf("an OIDC provider's subject claim is refused %s at %v", code, pointers)
	}
}

func TestAnOAuth2ProviderIsTestableOnceItKnowsItsAddresses(t *testing.T) {
	in := oauth2Input()
	in.OAuth2.ClientID, in.OAuth2.ClientSecret, in.Domains = nil, nil, nil
	if err := draft(t, in).CheckTestable(); err != nil {
		t.Errorf("with its addresses: %v", err)
	}
	in.OAuth2.UserInfoURL = nil
	if _, missing := incomplete(t, draft(t, in).CheckTestable()); !slices.Contains(missing, "userinfo_url") {
		t.Errorf("missing = %v, want userinfo_url named", missing)
	}
}

func TestAnOAuth2ProviderVouchesOnlyForAVerifiedEmailUnlessToldOtherwise(t *testing.T) {
	p := draft(t, oauth2Input())
	claims := identity.VerifiedClaims{Subject: "1", Email: "ada@example.com"}
	if p.Vouches(claims) {
		t.Error("it vouches for an unverified email")
	}
	claims.EmailVerified = true
	if !p.Vouches(claims) {
		t.Error("it does not vouch for a verified email in its domains")
	}
	p.OAuth2.RequireVerifiedEmail, claims.EmailVerified = false, false
	if !p.Vouches(claims) {
		t.Error("it does not vouch for an unverified email where none needs verifying")
	}
}

// An identity is its subject at the provider: read from another address or
// another field, the same value may name another person.
func TestWhatMovesTheSubjectsOfAnOAuth2Provider(t *testing.T) {
	p := draft(t, oauth2Input())
	for name, tc := range map[string]struct {
		change identity.ProviderChange
		moves  bool
	}{
		"the user-info address": {identity.ProviderChange{UserInfoURL: new("https://other.example.com/user")}, true},
		"the subject's field":   {identity.ProviderChange{Claims: &identity.ClaimsChange{Subject: new("login")}}, true},
		"the authorization address": {
			identity.ProviderChange{AuthorizationURL: new("https://other.example.com/a")}, false,
		},
		"another field": {identity.ProviderChange{Claims: &identity.ClaimsChange{Name: new("full_name")}}, false},
	} {
		q, err := p.CheckChange(tc.change)
		if err != nil {
			t.Fatal(err)
		}
		if got := p.OAuth2.MovesSubjects(*q.OAuth2); got != tc.moves {
			t.Errorf("%s: moves the subjects %v, want %v", name, got, tc.moves)
		}
	}
}

func TestTheDefaultVerificationSpeaksOfTheDefaultEmailFieldAlone(t *testing.T) {
	for _, tc := range []struct {
		email, verified string
		want            bool
	}{
		{"email", "email_verified", true},
		{"email", "confirmed", true},
		{"mail", "mail_confirmed", true},
		{"mail", "email_verified", false},
	} {
		if got := (identity.Claims{Email: tc.email, EmailVerified: tc.verified}).VerifiesEmail(); got != tc.want {
			t.Errorf("%s vouches for %s = %v, want %v", tc.verified, tc.email, got, tc.want)
		}
	}
}
