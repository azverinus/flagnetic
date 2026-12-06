package sso_test

import (
	"crypto/rand"
	"strings"
	"testing"

	"github.com/azverinus/flagnetic/internal/testkit"
)

// wantEmailRefused fails unless the sign-in in b ended on the sign-in page
// with email_not_allowed, naming the address the person used.
func wantEmailRefused(t *testing.T, v testkit.Visit, b *testkit.Browser, email string) {
	t.Helper()
	wantError(t, v, b, "email_not_allowed")
	if got := v.Query("email"); got != email {
		t.Errorf("the refusal names the address %q, want %q", got, email)
	}
}

func TestAPersonalAddressIsRefusedForItsDomainAndAWorkOneNobodyHoldsAsNotFound(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, func(p *provider) { p.autoProvision, p.linkByEmail = false, true })
	signIn := func(email string) (testkit.Visit, *testkit.Browser) {
		t.Helper()
		idp.NextClaims(map[string]any{"sub": "sub-" + email, "email": email})
		b := testkit.NewBrowser(t, e.srv.URL)
		return e.signIn(t, b, slug, "", e.opts()), b
	}
	name := strings.ToLower(rand.Text()[:10])

	// The address reaches the page as the provider sent it, whatever it holds.
	personal := name + "+a&b=c@Mail.example.org"
	v, b := signIn(personal)
	wantEmailRefused(t, v, b, personal)
	if v.Query("provider") != "" {
		t.Errorf("the refusal ended at %s, want no provider named", v.URL)
	}
	if testkit.Metric(t, e.srv.Scrape(t), `flagnetic_sso_sign_ins_total{kind="oidc",result="email_not_allowed"}`) != 1 {
		t.Error("flagnetic_sso_sign_ins_total{result=email_not_allowed} is not 1")
	}

	// A member holding the address is refused alike, and the refusal fills no
	// audit trail of theirs: the provider does not vouch for who claims it.
	m := testkit.NewMember(t, e.pool, testkit.WithEmail(name+"@example.org"))
	v, b = signIn(m.Email)
	wantEmailRefused(t, v, b, m.Email)
	if failed := e.auditedOf(t, "auth.sign_in_failed", m); len(failed) != 0 {
		t.Errorf("auth.sign_in_failed = %v, want none", failed)
	}

	v, b = signIn(uniqueEmail())
	wantError(t, v, b, "member_not_found")
	if v.Query("email") != "" {
		t.Errorf("member_not_found ended at %s, want no address named", v.URL)
	}
}
