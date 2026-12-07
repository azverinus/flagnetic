package sso_test

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// yandexSignIn signs the person with this id and these addresses, the default
// one first, in through slug, in a new browser.
func (e env) yandexSignIn(t *testing.T, idp *testkit.FakeOAuth2, slug, id, defaultEmail string, emails ...string) (*testkit.Browser, testkit.Visit) {
	t.Helper()
	idp.NextPerson(map[string]any{"id": id, "default_email": defaultEmail, "emails": append([]string{defaultEmail}, emails...), "groups": []string{"acme"}})
	b := testkit.NewBrowser(t, e.srv.URL)
	return b, e.signIn(t, b, slug, "", e.at(idp))
}

func personalAddress(work string) string {
	return strings.Replace(work, "@example.com", "@home.example.org", 1)
}

func TestYandexAdmitsCorporateAddressesAndRefusesPersonalOnes(t *testing.T) {
	idp := testkit.StartFakeYandex(t)
	e := start(t, testkit.WithProviderFeatures(), testkit.WithFakeOAuth2(idp))
	slug := e.createPreset(t, idp, management.AuthProviderPresetYandex, func(b *management.AuthProviderCreate) { b.RequireVerifiedEmail = new(false) })

	work := uniqueEmail()
	b, v := e.yandexSignIn(t, idp, slug, "y-"+work, work)
	wantSignedInAs(t, b, v, work)
	if name := signedIn(t, b).Member.DisplayName; name != "Ada Lovelace" {
		t.Errorf("the member is called %q", name)
	}
	if got := e.audited(t, "identity.linked", "member_email", work); len(got) != 1 || got[0]["subject"] != "y-"+work {
		t.Errorf("identity.linked = %v, want the account's id as the subject", got)
	}
	if q := idp.Authorized(); q.Get("scope") != "login:email login:info" || q.Get("redirect_uri") != publicURL+"/sso/"+slug+"/callback" {
		t.Errorf("Yandex ID was asked for %v", q)
	}

	// The work address beside a personal default one.
	beside := uniqueEmail()
	b, v = e.yandexSignIn(t, idp, slug, "y-"+beside, personalAddress(beside), beside)
	wantSignedInAs(t, b, v, beside)

	personal := personalAddress(uniqueEmail())
	b, v = e.yandexSignIn(t, idp, slug, "y-"+personal, personal)
	wantEmailRefused(t, v, b, personal)
	if n := e.memberCount(t, personal); n != 0 {
		t.Errorf("%d members provisioned", n)
	}
}

// Yandex ID does not say whether an address was confirmed, so by default
// nobody becomes a member, or another's, by one.
func TestYandexAddressesAreUnverified(t *testing.T) {
	idp := testkit.StartFakeYandex(t)
	e := start(t, testkit.WithProviderFeatures(), testkit.WithFakeOAuth2(idp))
	slug := e.createPreset(t, idp, management.AuthProviderPresetYandex, nil)
	held, stranger := testkit.NewMember(t, e.pool, testkit.WithEmail(uniqueEmail())), uniqueEmail()
	secret, invited := e.inviteTo(t, uniqueEmail(), "", "")
	offered := func() bool {
		t.Helper()
		res, err := testkit.NewBrowser(t, e.srv.URL).GetInvitationWithResponse(t.Context(), secret)
		if err != nil || res.JSON200 == nil {
			t.Fatalf("GET the invitation = %d: %v", res.StatusCode(), err)
		}
		return slices.ContainsFunc(res.JSON200.Providers, func(p management.AuthMethodProvider) bool { return p.Slug == slug })
	}
	if offered() {
		t.Error("the invitation offers the provider, which would refuse the person invited")
	}
	for _, email := range []string{held.Email, stranger, invited.Email} {
		// Not even a field that claims it says so.
		idp.NextPerson(map[string]any{"id": "y-" + email, "default_email": email, "emails": []string{email}, "email_verified": true})
		b := testkit.NewBrowser(t, e.srv.URL)
		wantError(t, e.signIn(t, b, slug, "", e.at(idp)), b, "member_not_found")
	}
	if n := e.memberCount(t, stranger); n != 0 {
		t.Errorf("%d members provisioned", n)
	}

	// A member who linked their account is known by the link.
	m := e.passwordMember(t)
	idp.NextPerson(map[string]any{"id": "own", "default_email": stranger})
	res, err := m.b.LinkMyIdentityWithResponse(t.Context(), slug, management.IdentityLinkStart{})
	if err != nil || res.JSON200 == nil {
		t.Fatalf("starting a link = %d, %v: %s", res.StatusCode(), err, res.Body)
	}
	wantSettings(t, m.b.Visit(t, res.JSON200.StartUrl, e.at(idp)), "")
	b, v := e.yandexSignIn(t, idp, slug, "own", stranger)
	wantSignedInAs(t, b, v, m.Email)

	edited, err := e.session(t).UpdateAuthProviderWithResponse(t.Context(), slug, &management.UpdateAuthProviderParams{IfMatch: new(`"1"`)},
		management.AuthProviderPatch{RequireVerifiedEmail: new(false)})
	if err != nil || edited.JSON200 == nil {
		t.Fatalf("requiring no verified email = %d, %v: %s", edited.StatusCode(), err, edited.Body)
	}
	if !offered() {
		t.Error("the invitation does not offer the provider, which now accepts it")
	}
	b, v = e.yandexSignIn(t, idp, slug, "y-"+invited.Email, invited.Email)
	wantSignedInAs(t, b, v, invited.Email)
}

func TestYandexSendsNoGroups(t *testing.T) {
	idp := testkit.StartFakeYandex(t)
	e := start(t, testkit.WithProviderFeatures(), testkit.WithFakeOAuth2(idp))
	slug := e.createPreset(t, idp, management.AuthProviderPresetYandex, func(b *management.AuthProviderCreate) {
		b.RequireVerifiedEmail, b.RequiredGroups = new(false), &[]string{"acme"}
	})
	email := uniqueEmail()
	b, v := e.yandexSignIn(t, idp, slug, "y-"+email, email)
	wantError(t, v, b, "group_not_allowed")
}

func TestYandexIsAskedToHaveThePersonConfirmTheirAccountToReauthenticate(t *testing.T) {
	idp := testkit.StartFakeYandex(t)
	c := testkit.Clock()
	e := start(t, testkit.WithProviderFeatures(), testkit.WithClock(c), testkit.WithFakeOAuth2(idp))
	slug := e.createPreset(t, idp, management.AuthProviderPresetYandex, func(b *management.AuthProviderCreate) { b.RequireVerifiedEmail = new(false) })
	email := uniqueEmail()
	b, v := e.yandexSignIn(t, idp, slug, "own", email)
	wantSignedInAs(t, b, v, email)
	if q := idp.Authorized(); q.Has("force_confirm") {
		t.Errorf("a sign-in asked with %v", q)
	}
	c.Advance(20 * time.Minute)

	idp.NextPerson(map[string]any{"id": "own"})
	wantSettings(t, b.Visit(t, e.reauthenticateURL(slug, ""), e.at(idp)), "")
	if got := authenticatedAt(t, b); !got.Equal(c.Now()) {
		t.Errorf("authenticated_at = %v, want %v", got, c.Now())
	}
	if q := idp.Authorized(); q.Get("force_confirm") != "yes" || q.Has("prompt") {
		t.Errorf("Yandex ID was asked with %v, want force_confirm=yes", q)
	}
}
