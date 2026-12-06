package sso_test

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/infra/in/http/scim"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// memberAt is a member with a password, signed in in a browser.
type memberAt struct {
	testkit.Member
	b *testkit.Browser
}

func (e env) passwordMember(t *testing.T) memberAt {
	t.Helper()
	m := testkit.NewMember(t, testkit.Pool(t))
	b := testkit.NewBrowser(t, e.srv.URL)
	b.SignIn(t, m.Email, m.Password)
	return memberAt{Member: m, b: b}
}

// provisionedMember signs a person in through slug, which provisions a member
// without a password.
func (e env) provisionedMember(t *testing.T, idp *testkit.ForgingIDP, slug, subject string) (string, *testkit.Browser) {
	t.Helper()
	email := uniqueEmail()
	idp.NextClaims(map[string]any{"email": email, "sub": subject})
	b := testkit.NewBrowser(t, e.srv.URL)
	if v := e.signIn(t, b, slug, "", e.opts()); signedIn(t, b) == nil {
		t.Fatalf("provisioning a member through %s ended at %s", slug, v.URL)
	}
	return email, b
}

// link links an identity with subject at slug to the member signed in in b
// and follows the provider's answer to the end.
func (e env) link(t *testing.T, idp *testkit.ForgingIDP, b *testkit.Browser, slug, subject string, returnTo *string) testkit.Visit {
	t.Helper()
	return e.linkClaiming(t, idp, b, slug, map[string]any{"email": uniqueEmail(), "email_verified": false, "sub": subject}, returnTo)
}

// linkClaiming is link for the person the provider describes with claims.
func (e env) linkClaiming(t *testing.T, idp *testkit.ForgingIDP, b *testkit.Browser, slug string, claims map[string]any, returnTo *string) testkit.Visit {
	t.Helper()
	idp.NextClaims(claims)
	res, err := b.LinkMyIdentityWithResponse(t.Context(), slug, management.IdentityLinkStart{ReturnTo: returnTo})
	if err != nil || res.JSON200 == nil {
		t.Fatalf("POST /me/identities/%s/link = %v, %v: %s", slug, res.StatusCode(), err, res.Body)
	}
	return b.Visit(t, res.JSON200.StartUrl, e.opts())
}

func methodsOf(t *testing.T, b *testkit.Browser) management.MemberAuthMethods {
	t.Helper()
	res, err := b.ListMyIdentitiesWithResponse(t.Context())
	if err != nil || res.JSON200 == nil {
		t.Fatalf("GET /me/identities = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	return *res.JSON200
}

func identityAt(t *testing.T, m management.MemberAuthMethods, slug string) management.LinkedIdentity {
	t.Helper()
	for _, i := range m.Identities {
		if i.Provider == slug {
			return i
		}
	}
	t.Fatalf("no identity at %s among %+v", slug, m.Identities)
	return management.LinkedIdentity{}
}

func wantSettings(t *testing.T, v testkit.Visit, errCode string) {
	t.Helper()
	if v.URL.Path != "/settings" || v.Query("error") != errCode {
		t.Errorf("the visit ended at %s, want /settings with error=%q", v.URL, errCode)
	}
}

func TestTheAuthMethodsListThePasswordAndEveryIdentity(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	first, second := e.forged(t, idp, nil), e.forged(t, idp, nil)
	m := e.passwordMember(t)

	none := methodsOf(t, m.b)
	if !none.Password.Set || none.Password.SetAt == nil || len(none.Identities) != 0 {
		t.Fatalf("a member with a password and no identity: %+v", none)
	}
	e.link(t, idp, m.b, first, "first-subject", nil)
	e.link(t, idp, m.b, second, "second-subject", nil)

	got := methodsOf(t, m.b)
	if len(got.Identities) != 2 {
		t.Fatalf("identities = %+v, want two", got.Identities)
	}
	i := identityAt(t, got, first)
	if i.Subject != "first-subject" || i.Kind != management.AuthProviderKindOidc || !i.ProviderEnabled || i.LastSignInAt != nil {
		t.Errorf("the first identity = %+v", i)
	}

	// An instance admin sees the same; another member does not.
	res, err := e.admin.ListMemberIdentitiesWithResponse(t.Context(), m.ID.String())
	if err != nil || res.JSON200 == nil || len(res.JSON200.Identities) != 2 || !res.JSON200.Password.Set {
		t.Fatalf("GET /members/{m}/identities = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	other := e.passwordMember(t)
	denied, err := other.b.ListMemberIdentitiesWithResponse(t.Context(), m.ID.String())
	if err != nil || denied.StatusCode() != http.StatusForbidden {
		t.Errorf("another member reading the identities = %v, %v", denied.StatusCode(), err)
	}
	if res, err := e.admin.ListMemberIdentitiesWithResponse(t.Context(), "00000000-0000-4000-8000-000000000000"); err != nil || res.StatusCode() != http.StatusNotFound {
		t.Errorf("the identities of an unknown member = %v, %v", res.StatusCode(), err)
	}
}

func TestSigningInRecordsTheLastSignInOfTheIdentity(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	_, b := e.provisionedMember(t, idp, slug, "sso-subject")

	methods := methodsOf(t, b)
	if methods.Password.Set || methods.Password.SetAt != nil {
		t.Errorf("a member signed in through a provider holds a password: %+v", methods.Password)
	}
	if i := identityAt(t, methods, slug); i.LastSignInAt == nil {
		t.Error("the identity records no sign-in")
	}
}

func TestLinkingWhileSignedInAddsTheIdentityWhateverItsEmail(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, func(p *provider) { p.autoProvision = false })
	m := e.passwordMember(t)
	session := m.b.Cookie(management.SessionCookie)

	v := e.link(t, idp, m.b, slug, "link-subject", ptr("/settings/profile"))

	if v.URL.Path != "/settings/profile" || v.Query("error") != "" {
		t.Fatalf("the link ended at %s", v.URL)
	}
	if got := m.b.Cookie(management.SessionCookie); got != session {
		t.Error("linking replaced the session")
	}
	if m.b.Cookie("flagnetic_sso") != "" {
		t.Error("the attempt cookie outlived the link")
	}
	if i := identityAt(t, methodsOf(t, m.b), slug); i.Subject != "link-subject" {
		t.Errorf("identity = %+v", i)
	}
	if got := e.audited(t, "identity.linked", "member_email", m.Email); len(got) != 1 || got[0]["provider"] != slug {
		t.Errorf("identity.linked = %v", got)
	}

	// The identity signs its member in from another browser.
	idp.NextClaims(map[string]any{"email": uniqueEmail(), "sub": "link-subject"})
	other := testkit.NewBrowser(t, e.srv.URL)
	e.signIn(t, other, slug, "", e.opts())
	if me := signedIn(t, other); me == nil || me.Member.Email != m.Email {
		t.Errorf("signing in through the linked identity = %+v", me)
	}
}

func TestLinkingToAnAnswerThatLeavesNoReturnToLandsOnTheSettings(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	m := e.passwordMember(t)

	for name, returnTo := range map[string]*string{"absent": nil, "off this instance": ptr("https://evil.example/x"), "backslash": ptr(`/\evil.example`)} {
		t.Run(name, func(t *testing.T) {
			v := e.link(t, idp, m.b, slug, "subject-"+strings.ReplaceAll(name, " ", "-"), returnTo)
			if v.URL.Path != "/settings" || v.URL.Host != strings.TrimPrefix(e.srv.URL, "http://") {
				t.Errorf("the link ended at %s", v.URL)
			}
		})
	}
}

func TestLinkingAnIdentityLinkedToAnotherMemberLinksNothing(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	holder, latecomer := e.passwordMember(t), e.passwordMember(t)
	e.link(t, idp, holder.b, slug, "taken-subject", nil)

	v := e.link(t, idp, latecomer.b, slug, "taken-subject", nil)

	wantSettings(t, v, "identity_linked")
	if n := len(methodsOf(t, latecomer.b).Identities); n != 0 {
		t.Errorf("the latecomer holds %d identities", n)
	}
	if n := len(methodsOf(t, holder.b).Identities); n != 1 {
		t.Errorf("the holder holds %d identities", n)
	}
	if n := len(e.audited(t, "identity.linked", "member_email", latecomer.Email)); n != 0 {
		t.Errorf("%d identity.linked entries for the latecomer", n)
	}
}

func TestLinkingAnIdentityTheMemberHoldsAlreadyLinksItOnce(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	m := e.passwordMember(t)

	e.link(t, idp, m.b, slug, "again-subject", nil)
	v := e.link(t, idp, m.b, slug, "again-subject", nil)

	if v.URL.Query().Get("error") != "" {
		t.Errorf("linking the same subject twice ended at %s", v.URL)
	}
	if n := len(methodsOf(t, m.b).Identities); n != 1 {
		t.Errorf("%d identities after linking one subject twice", n)
	}
	if n := len(e.audited(t, "identity.linked", "member_email", m.Email)); n != 1 {
		t.Errorf("%d identity.linked entries for one link", n)
	}
}

func TestALinkCompletesOnlyInTheBrowserAndSessionThatStartedIt(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)

	hold := func(t *testing.T, m memberAt) string {
		t.Helper()
		idp.NextClaims(map[string]any{"email": uniqueEmail(), "sub": "held-" + m.Email})
		res, err := m.b.LinkMyIdentityWithResponse(t.Context(), slug, management.IdentityLinkStart{})
		if err != nil || res.JSON200 == nil {
			t.Fatalf("starting a link = %v, %v", res.StatusCode(), err)
		}
		o := e.opts()
		o.Stop = func(u *url.URL) bool { return strings.HasPrefix(u.Path, "/sso/complete/") }
		return m.b.Visit(t, res.JSON200.StartUrl, o).URL.String()
	}
	done := func(t *testing.T, m memberAt) {
		t.Helper()
		if n := len(methodsOf(t, m.b).Identities); n != 0 {
			t.Errorf("%d identities linked", n)
		}
	}

	t.Run("another browser of the same member", func(t *testing.T) {
		m := e.passwordMember(t)
		completion := hold(t, m)
		other := testkit.NewBrowser(t, e.srv.URL)
		other.SignIn(t, m.Email, m.Password)

		wantSettings(t, other.Visit(t, completion, testkit.VisitOptions{}), "attempt_mismatch")
		done(t, m)
	})
	t.Run("a browser signed in as another member", func(t *testing.T) {
		m, intruder := e.passwordMember(t), e.passwordMember(t)
		completion := hold(t, m)

		wantSettings(t, intruder.b.Visit(t, completion, testkit.VisitOptions{}), "attempt_mismatch")
		done(t, m)
		done(t, intruder)
	})
	t.Run("the same browser signed in afresh", func(t *testing.T) {
		m := e.passwordMember(t)
		completion := hold(t, m)
		m.b.SignIn(t, m.Email, m.Password)

		// The attempt was bound to the session that started it, and is spent.
		if v := m.b.Visit(t, completion, testkit.VisitOptions{}); v.Query("error") == "" {
			t.Errorf("the link ended at %s", v.URL)
		}
		done(t, m)
	})
	t.Run("a browser signed out", func(t *testing.T) {
		m := e.passwordMember(t)
		completion := hold(t, m)
		if res, err := m.b.SignOutWithResponse(t.Context()); err != nil || res.StatusCode() != http.StatusNoContent {
			t.Fatalf("signing out = %v, %v", res.StatusCode(), err)
		}

		if v := m.b.Visit(t, completion, testkit.VisitOptions{}); v.Query("error") == "" {
			t.Errorf("the link ended at %s", v.URL)
		}
		if m.b.Cookie(management.SessionCookie) != "" {
			t.Error("completing a link opened a session")
		}
	})
}

func TestOnlyASessionStartsALinkAndOnlyAnEnabledProviderIsLinked(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	m := e.passwordMember(t)

	token := testkit.PersonalToken(t, testkit.Pool(t), m.ID, "link")
	viaToken := testkit.Client(t, e.srv, token)
	if res, err := viaToken.LinkMyIdentityWithResponse(t.Context(), slug, management.IdentityLinkStart{}); err != nil || res.StatusCode() != http.StatusForbidden {
		t.Errorf("a token starting a link = %v, %v", res.StatusCode(), err)
	}
	if res, err := m.b.LinkMyIdentityWithResponse(t.Context(), "nope", management.IdentityLinkStart{}); err != nil || res.StatusCode() != http.StatusNotFound {
		t.Errorf("linking an unknown provider = %v, %v", res.StatusCode(), err)
	}
	disable, err := e.admin.DisableAuthProviderWithResponse(t.Context(), slug)
	if err != nil || disable.StatusCode() != http.StatusOK {
		t.Fatalf("disabling the provider = %v, %v: %s", disable.StatusCode(), err, disable.Body)
	}
	if res, err := m.b.LinkMyIdentityWithResponse(t.Context(), slug, management.IdentityLinkStart{}); err != nil || res.StatusCode() != http.StatusNotFound {
		t.Errorf("linking a disabled provider = %v, %v", res.StatusCode(), err)
	}
	// The identity of a token reads the methods all the same.
	if res, err := viaToken.ListMyIdentitiesWithResponse(t.Context()); err != nil || res.StatusCode() != http.StatusOK {
		t.Errorf("a token reading the identities = %v, %v", res.StatusCode(), err)
	}
}

func TestAnIdentityIsUnlinkedWhileAnotherWayInRemains(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, func(p *provider) { p.autoProvision = false })
	m := e.passwordMember(t)
	e.link(t, idp, m.b, slug, "unlink-subject", nil)
	linked := identityAt(t, methodsOf(t, m.b), slug)

	res, err := m.b.UnlinkMyIdentityWithResponse(t.Context(), linked.Id.String())

	if err != nil || res.StatusCode() != http.StatusNoContent {
		t.Fatalf("DELETE /me/identities/{identity} = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	if n := len(methodsOf(t, m.b).Identities); n != 0 {
		t.Errorf("%d identities after unlinking", n)
	}
	if got := e.auditedBefore(t, "identity.unlinked", "member_email", m.Email); len(got) != 1 || got[0]["provider"] != slug {
		t.Errorf("identity.unlinked = %v", got)
	}
	// The identity no longer signs anyone in.
	idp.NextClaims(map[string]any{"email": uniqueEmail(), "sub": "unlink-subject"})
	again := testkit.NewBrowser(t, e.srv.URL)
	wantError(t, e.signIn(t, again, slug, "", e.opts()), again, "member_not_found")

	// Gone, or another member's, is not found.
	if res, err := m.b.UnlinkMyIdentityWithResponse(t.Context(), linked.Id.String()); err != nil || res.StatusCode() != http.StatusNotFound {
		t.Errorf("unlinking twice = %v, %v", res.StatusCode(), err)
	}
	if res, err := m.b.UnlinkMyIdentityWithResponse(t.Context(), "not-an-identifier"); err != nil || res.StatusCode() != http.StatusNotFound {
		t.Errorf("unlinking a malformed identifier = %v, %v", res.StatusCode(), err)
	}
}

func TestTheLastWayInIsNeverUnlinked(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	_, b := e.provisionedMember(t, idp, slug, "only-subject")
	only := identityAt(t, methodsOf(t, b), slug)

	res, err := b.UnlinkMyIdentityWithResponse(t.Context(), only.Id.String())

	if err != nil || res.StatusCode() != http.StatusConflict || !strings.Contains(string(res.Body), `"last_auth_method"`) {
		t.Fatalf("unlinking the only identity of a member without a password = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	if n := len(methodsOf(t, b).Identities); n != 1 {
		t.Errorf("%d identities after the refusal", n)
	}
	if n := len(e.audited(t, "identity.unlinked", "provider", slug)); n != 0 {
		t.Errorf("%d identity.unlinked entries for a refused unlink", n)
	}
}

func TestAnIdentityAtADisabledProviderIsNoWayIn(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	disabled, backup := e.forged(t, idp, nil), e.forged(t, idp, nil)
	m := e.passwordMember(t)
	e.link(t, idp, m.b, disabled, "disabled-subject", nil)
	e.link(t, idp, m.b, backup, "backup-subject", nil)
	if res, err := m.b.RemoveMyPasswordWithResponse(t.Context()); err != nil || res.StatusCode() != http.StatusNoContent {
		t.Fatalf("removing the password = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	if res, err := e.admin.DisableAuthProviderWithResponse(t.Context(), disabled); err != nil || res.StatusCode() != http.StatusOK {
		t.Fatalf("disabling the provider = %v, %v: %s", res.StatusCode(), err, res.Body)
	}

	methods := methodsOf(t, m.b)
	if identityAt(t, methods, disabled).ProviderEnabled {
		t.Error("an identity at a disabled provider is listed as enabled")
	}
	// The backup is the only way in left.
	res, err := m.b.UnlinkMyIdentityWithResponse(t.Context(), identityAt(t, methods, backup).Id.String())
	if err != nil || res.StatusCode() != http.StatusConflict {
		t.Errorf("unlinking the identity that is the only way in = %v, %v", res.StatusCode(), err)
	}
	// The one at the disabled provider was no way in, so it goes.
	res, err = m.b.UnlinkMyIdentityWithResponse(t.Context(), identityAt(t, methods, disabled).Id.String())
	if err != nil || res.StatusCode() != http.StatusNoContent {
		t.Errorf("unlinking an identity at a disabled provider = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
}

func TestAPasswordIsRemovedWhileAnIdentityRemains(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	m := e.passwordMember(t)

	res, err := m.b.RemoveMyPasswordWithResponse(t.Context())
	if err != nil || res.StatusCode() != http.StatusConflict || !strings.Contains(string(res.Body), `"last_auth_method"`) {
		t.Fatalf("removing the only way in = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	if !methodsOf(t, m.b).Password.Set {
		t.Fatal("the refused removal removed the password")
	}

	e.link(t, idp, m.b, slug, "keeper-subject", nil)
	res, err = m.b.RemoveMyPasswordWithResponse(t.Context())
	if err != nil || res.StatusCode() != http.StatusNoContent {
		t.Fatalf("removing the password beside an identity = %v, %v: %s", res.StatusCode(), err, res.Body)
	}

	if p := methodsOf(t, m.b).Password; p.Set || p.SetAt != nil {
		t.Errorf("password = %+v after removing it", p)
	}
	if got := e.audited(t, "password.removed", "email", m.Email); len(got) != 1 {
		t.Errorf("password.removed = %v", got)
	}
	fresh := testkit.NewBrowser(t, e.srv.URL)
	signIn, err := fresh.SignInWithResponse(t.Context(), management.SignInRequest{Email: m.Email, Password: m.Password})
	if err != nil || signIn.JSON200 != nil {
		t.Errorf("signing in with the removed password = %v, %v", signIn.StatusCode(), err)
	}
	// Removing what is not there changes nothing.
	if res, err := m.b.RemoveMyPasswordWithResponse(t.Context()); err != nil || res.StatusCode() != http.StatusNoContent {
		t.Errorf("removing the password twice = %v, %v", res.StatusCode(), err)
	}
	if got := e.audited(t, "password.removed", "email", m.Email); len(got) != 1 {
		t.Errorf("password.removed = %d entries after a second removal", len(got))
	}
}

func TestOnlyASessionRemovesAPassword(t *testing.T) {
	e := start(t)
	m := e.passwordMember(t)
	token := testkit.PersonalToken(t, testkit.Pool(t), m.ID, "remove")

	res, err := testkit.Client(t, e.srv, token).RemoveMyPasswordWithResponse(t.Context())

	if err != nil || res.StatusCode() != http.StatusForbidden {
		t.Errorf("a token removing the password = %v, %v", res.StatusCode(), err)
	}
}

func TestAnInstanceAdminUnlinksAMembersIdentityUnderTheSameRules(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	email, ssoOnly := e.provisionedMember(t, idp, slug, "sso-only-subject")
	ssoOnlyID := memberID(t, e, email)
	ssoIdentity := identityAt(t, methodsOf(t, ssoOnly), slug)
	withPassword := e.passwordMember(t)
	e.link(t, idp, withPassword.b, slug, "with-password-subject", nil)
	passwordIdentity := identityAt(t, methodsOf(t, withPassword.b), slug)

	// The last way in of a member stays, whoever unlinks it.
	res, err := e.admin.UnlinkMemberIdentityWithResponse(t.Context(), ssoOnlyID, ssoIdentity.Id.String())
	if err != nil || res.StatusCode() != http.StatusConflict {
		t.Errorf("unlinking an only way in = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	// An identity of another member is not found under this one.
	res, err = e.admin.UnlinkMemberIdentityWithResponse(t.Context(), ssoOnlyID, passwordIdentity.Id.String())
	if err != nil || res.StatusCode() != http.StatusNotFound {
		t.Errorf("unlinking an identity of another member = %v, %v", res.StatusCode(), err)
	}
	// Only an instance admin does it.
	res, err = withPassword.b.UnlinkMemberIdentityWithResponse(t.Context(), withPassword.ID.String(), passwordIdentity.Id.String())
	if err != nil || res.StatusCode() != http.StatusForbidden {
		t.Errorf("a member unlinking through the instance admin's address = %v, %v", res.StatusCode(), err)
	}
	res, err = e.admin.UnlinkMemberIdentityWithResponse(t.Context(), withPassword.ID.String(), passwordIdentity.Id.String())
	if err != nil || res.StatusCode() != http.StatusNoContent {
		t.Fatalf("unlinking with the password beside = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	if got := e.auditedBefore(t, "identity.unlinked", "member_email", withPassword.Email); len(got) != 1 {
		t.Errorf("identity.unlinked = %v", got)
	}
	if signedIn(t, withPassword.b) == nil {
		t.Error("the member's session ended with the unlink")
	}

	// A deactivated member signs in nowhere, so their last identity may go.
	deactivate, err := e.admin.DeactivateMemberWithResponse(t.Context(), ssoOnlyID)
	if err != nil || deactivate.StatusCode() != http.StatusOK {
		t.Fatalf("deactivating = %v, %v: %s", deactivate.StatusCode(), err, deactivate.Body)
	}
	res, err = e.admin.UnlinkMemberIdentityWithResponse(t.Context(), ssoOnlyID, ssoIdentity.Id.String())
	if err != nil || res.StatusCode() != http.StatusNoContent {
		t.Errorf("unlinking from a deactivated member = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
}

func TestAProviderWithIdentitiesIsDeletedOnceTheyAreUnlinked(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	m := e.passwordMember(t)
	e.link(t, idp, m.b, slug, "delete-subject", nil)

	res, err := e.admin.DeleteAuthProviderWithResponse(t.Context(), slug)
	if err != nil || res.StatusCode() != http.StatusConflict {
		t.Fatalf("deleting a provider with an identity = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	un, err := e.admin.UnlinkMemberIdentityWithResponse(t.Context(), m.ID.String(), identityAt(t, methodsOf(t, m.b), slug).Id.String())
	if err != nil || un.StatusCode() != http.StatusNoContent {
		t.Fatalf("unlinking = %v, %v", un.StatusCode(), err)
	}
	res, err = e.admin.DeleteAuthProviderWithResponse(t.Context(), slug)
	if err != nil || res.StatusCode() != http.StatusNoContent {
		t.Errorf("deleting the provider once unlinked = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
}

func TestReactivatingAMemberWhoHoldsAnIdentityMakesThemActive(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	email, _ := e.provisionedMember(t, idp, slug, "back-subject")
	id := memberID(t, e, email)
	if res, err := e.admin.DeactivateMemberWithResponse(t.Context(), id); err != nil || res.StatusCode() != http.StatusOK {
		t.Fatalf("deactivating = %v, %v: %s", res.StatusCode(), err, res.Body)
	}

	res, err := e.session(t).ReactivateMemberWithResponse(t.Context(), id)

	if err != nil || res.JSON200 == nil || res.JSON200.Member.Status != management.MemberStatusActive {
		t.Fatalf("reactivating a member with an identity and no password = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	if res.JSON200.Invitation != nil {
		t.Error("reactivating an active member issued an invitation")
	}
}

func TestReactivatingAMemberWithNoWayInInvitesThemAgain(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	email, _ := e.provisionedMember(t, idp, slug, "gone-subject")
	id := memberID(t, e, email)
	deactivate, err := e.admin.DeactivateMemberWithResponse(t.Context(), id)
	if err != nil || deactivate.StatusCode() != http.StatusOK {
		t.Fatalf("deactivating = %v, %v", deactivate.StatusCode(), err)
	}
	linked, err := e.admin.ListMemberIdentitiesWithResponse(t.Context(), id)
	if err != nil || linked.JSON200 == nil || len(linked.JSON200.Identities) != 1 {
		t.Fatalf("listing identities = %v, %v", linked.StatusCode(), err)
	}
	un, err := e.admin.UnlinkMemberIdentityWithResponse(t.Context(), id, linked.JSON200.Identities[0].Id.String())
	if err != nil || un.StatusCode() != http.StatusNoContent {
		t.Fatalf("unlinking = %v, %v", un.StatusCode(), err)
	}

	res, err := e.session(t).ReactivateMemberWithResponse(t.Context(), id)

	if err != nil || res.JSON200 == nil || res.JSON200.Member.Status != management.MemberStatusInvited || res.JSON200.Invitation == nil {
		t.Errorf("reactivating a member with no way in = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
}

func TestReactivatingAMemberWhoseOnlyIdentityIsAtADisabledProviderInvitesThemAgain(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, nil)
	email, _ := e.provisionedMember(t, idp, slug, "stranded-subject")
	id := memberID(t, e, email)
	if res, err := e.admin.DeactivateMemberWithResponse(t.Context(), id); err != nil || res.StatusCode() != http.StatusOK {
		t.Fatalf("deactivating = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	if res, err := e.admin.DisableAuthProviderWithResponse(t.Context(), slug); err != nil || res.StatusCode() != http.StatusOK {
		t.Fatalf("disabling the provider = %v, %v: %s", res.StatusCode(), err, res.Body)
	}

	res, err := e.session(t).ReactivateMemberWithResponse(t.Context(), id)

	// An identity at a disabled provider signs nobody in, so it is no way in.
	if err != nil || res.JSON200 == nil || res.JSON200.Member.Status != management.MemberStatusInvited || res.JSON200.Invitation == nil {
		t.Errorf("reactivating a member whose only identity is at a disabled provider = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
}

// auditedBefore returns what entries of action held in before, where the
// field key equals value.
func (e env) auditedBefore(t *testing.T, action, key, value string) []map[string]any {
	t.Helper()
	res, err := e.admin.ListAuditEntriesWithResponse(t.Context(), &management.ListAuditEntriesParams{Action: &management.AuditAction{action}})
	if err != nil || res.JSON200 == nil {
		t.Fatalf("GET /audit = %v, %v", res.StatusCode(), err)
	}
	var out []map[string]any
	for _, entry := range res.JSON200.Items {
		if before, _ := entry.Before.(map[string]any); before != nil && before[key] == value {
			out = append(out, before)
		}
	}
	return out
}

// memberID returns the identifier of the member holding email.
func memberID(t *testing.T, e env, email string) string {
	t.Helper()
	res, err := e.admin.ListMembersWithResponse(t.Context(), &management.ListMembersParams{Q: &email})
	if err != nil || res.JSON200 == nil || len(res.JSON200.Items) != 1 {
		t.Fatalf("finding %s: %v, %v", email, res.StatusCode(), err)
	}
	return res.JSON200.Items[0].Id.String()
}

func TestLinkingAtAProviderThatCannotBeReachedIsBadGateway(t *testing.T) {
	e := start(t)
	// Nothing listens at the issuer: creating a provider does not ask it.
	slug := e.create(t, provider{issuer: "http://127.0.0.1:1", clientID: "client", clientSecret: "secret-of-the-client", domains: []string{"example.com"}})
	m := e.passwordMember(t)

	res, err := m.b.LinkMyIdentityWithResponse(t.Context(), slug, management.IdentityLinkStart{})

	if err != nil || res.StatusCode() != http.StatusBadGateway || !strings.Contains(string(res.Body), `"provider_unreachable"`) {
		t.Errorf("linking at an unreachable provider = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	if m.b.Cookie("flagnetic_sso") != "" {
		t.Error("an attempt cookie was set for a link that could not start")
	}
}

func TestUnlinkingAnIdentityOfAnUnknownMemberIsNotFound(t *testing.T) {
	e := start(t)

	res, err := e.admin.UnlinkMemberIdentityWithResponse(t.Context(), "00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002")

	if err != nil || res.StatusCode() != http.StatusNotFound {
		t.Errorf("unlinking an identity of an unknown member = %v, %v", res.StatusCode(), err)
	}
}

func TestAProvisionedMembersIdentityAtTheirProviderIsNotUnlinked(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	noFallback := func(p *provider) { p.autoProvision, p.linkByEmail = false, false }
	bound, other := e.forged(t, idp, noFallback), e.forged(t, idp, noFallback)
	address := uniqueEmail()
	created, err := e.scimClient(t, bound).CreateUserWithApplicationScimPlusJSONBodyWithResponse(t.Context(), scim.User{UserName: &address, ExternalId: ptr("sub-provisioned")})
	if err != nil || created.ApplicationscimJSON201 == nil {
		t.Fatalf("provisioning: %v, %d: %s", err, created.StatusCode(), created.Body)
	}
	idp.NextClaims(map[string]any{"sub": "sub-provisioned", "email": uniqueEmail()})
	b := testkit.NewBrowser(t, e.srv.URL)
	e.signIn(t, b, bound, "", e.opts())
	if signedIn(t, b) == nil {
		t.Fatal("the provisioned member could not sign in")
	}
	e.link(t, idp, b, other, "sub-other", nil)
	methods := methodsOf(t, b)
	id := memberID(t, e, address)

	// Their own and the instance admin's unlinking both meet the directory.
	for name, unlink := range map[string]func() (*http.Response, []byte){
		"the member": func() (*http.Response, []byte) {
			r, _ := b.UnlinkMyIdentityWithResponse(t.Context(), identityAt(t, methods, bound).Id.String())
			return r.HTTPResponse, r.Body
		},
		"an instance admin": func() (*http.Response, []byte) {
			r, _ := e.admin.UnlinkMemberIdentityWithResponse(t.Context(), id, identityAt(t, methods, bound).Id.String())
			return r.HTTPResponse, r.Body
		},
	} {
		t.Run(name, func(t *testing.T) {
			res, body := unlink()
			if res.StatusCode != http.StatusConflict || !strings.Contains(string(body), `"member_provisioned"`) {
				t.Errorf("unlinking the identity at the provisioning provider = %d: %s", res.StatusCode, body)
			}
		})
	}
	// An identity at another provider is the member's own.
	res, err := b.UnlinkMyIdentityWithResponse(t.Context(), identityAt(t, methods, other).Id.String())
	if err != nil || res.StatusCode() != http.StatusNoContent {
		t.Errorf("unlinking an identity at another provider = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
}

func TestUnlinkingTheLastIdentityAtAProviderTakesBackWhatItBrought(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, func(p *provider) { p.autoProvision, p.linkByEmail = false, true })
	other := e.forged(t, idp, func(p *provider) { p.autoProvision, p.linkByEmail = false, true })
	alpha, beta := e.project(t), e.project(t)
	e.mapGroups(t, slug, projectMapping("eng", alpha, "developer"), adminMapping("it-admins"))
	e.mapGroups(t, other, projectMapping("eng", beta, "viewer"))
	m := e.passwordMember(t)
	groups := map[string]any{"groups": []any{"eng", "it-admins"}}
	viaProvider := e.forgedPerson(t, idp, slug, m.Email, groups)
	viaOther := e.forgedPerson(t, idp, other, m.Email, groups)
	mid := idOf(t, viaProvider)
	e.wantGrants(t, alpha, mid, management.GrantSourceSso, slug, "developer")
	e.wantGrants(t, beta, mid, management.GrantSourceSso, other, "viewer")
	if !signedIn(t, viaProvider).Member.InstanceAdmin {
		t.Fatal("the mapped group did not make the member an instance admin")
	}
	linked := identityAt(t, methodsOf(t, m.b), slug)

	res, err := e.admin.UnlinkMemberIdentityWithResponse(t.Context(), m.ID.String(), linked.Id.String())

	if err != nil || res.StatusCode() != http.StatusNoContent {
		t.Fatalf("unlinking = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	e.wantGrants(t, alpha, mid, management.GrantSourceSso, slug)
	e.wantGrants(t, beta, mid, management.GrantSourceSso, other, "viewer")
	if signedIn(t, m.b).Member.InstanceAdmin {
		t.Error("the member stays instance admin after the provider that made them was unlinked")
	}
	if me, err := viaProvider.GetMeWithResponse(t.Context()); err != nil || me.StatusCode() != http.StatusUnauthorized {
		t.Errorf("a session opened through the unlinked provider = %v, %v", me.StatusCode(), err)
	}
	if me, err := viaOther.GetMeWithResponse(t.Context()); err != nil || me.StatusCode() != http.StatusOK {
		t.Errorf("a session opened through another provider = %v, %v", me.StatusCode(), err)
	}
	// The claim is gone: running the mappings again grants nothing back.
	if run := e.mapGroups(t, slug, projectMapping("eng", alpha, "developer"), adminMapping("it-admins")); run.Granted != 0 {
		t.Errorf("replacing the mappings granted %d after the unlink", run.Granted)
	}
	e.wantGrants(t, alpha, mid, management.GrantSourceSso, slug)
	entries := e.auditedBefore(t, "identity.unlinked", "member_email", m.Email)
	if len(entries) != 1 {
		t.Fatalf("identity.unlinked = %v", entries)
	}
	after := fieldsOf(t, e.unlinkedAfter(t, m.Email))
	want := map[string]any{"group_claim_removed": true, "access_revoked": float64(2), "sessions_revoked": float64(1)}
	for k, v := range want {
		if after[k] != v {
			t.Errorf("identity.unlinked after[%s] = %v, want %v (%v)", k, after[k], v, after)
		}
	}
}

// unlinkedAfter returns what the identity.unlinked entry of the member holding
// email recorded as taken back.
func (e env) unlinkedAfter(t *testing.T, email string) any {
	t.Helper()
	action := "identity.unlinked"
	res, err := e.admin.ListAuditEntriesWithResponse(t.Context(), &management.ListAuditEntriesParams{Action: &management.AuditAction{action}})
	if err != nil || res.JSON200 == nil {
		t.Fatalf("GET /audit = %v, %v", res.StatusCode(), err)
	}
	for _, entry := range res.JSON200.Items {
		if before, _ := entry.Before.(map[string]any); before != nil && before["member_email"] == email {
			return entry.After
		}
	}
	t.Fatalf("no identity.unlinked entry for %s", email)
	return nil
}

func TestUnlinkingOneOfTwoIdentitiesAtAProviderTakesBackNothing(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, func(p *provider) { p.autoProvision, p.linkByEmail = false, true })
	alpha := e.project(t)
	e.mapGroups(t, slug, projectMapping("eng", alpha, "developer"))
	m := e.passwordMember(t)
	via := e.forgedPerson(t, idp, slug, m.Email, map[string]any{"groups": []any{"eng"}})
	e.link(t, idp, m.b, slug, "second-subject", nil)
	identities := methodsOf(t, m.b).Identities
	if len(identities) != 2 {
		t.Fatalf("%d identities at the provider, want 2", len(identities))
	}

	res, err := m.b.UnlinkMyIdentityWithResponse(t.Context(), identities[0].Id.String())

	if err != nil || res.StatusCode() != http.StatusNoContent {
		t.Fatalf("unlinking = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	e.wantGrants(t, alpha, idOf(t, via), management.GrantSourceSso, slug, "developer")
	if me, err := via.GetMeWithResponse(t.Context()); err != nil || me.StatusCode() != http.StatusOK {
		t.Errorf("a session opened through the provider = %v, %v", me.StatusCode(), err)
	}
	if after := e.unlinkedAfter(t, m.Email); after != nil {
		t.Errorf("identity.unlinked after = %v, want none", after)
	}
}

func TestAnOIDCProviderWithIdentitiesKeepsItsIssuer(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	slug := e.forged(t, idp, func(p *provider) { p.autoProvision = false })
	m := e.passwordMember(t)
	e.link(t, idp, m.b, slug, "held-subject", nil)
	before := e.getProvider(t, slug)
	moved := management.AuthProviderPatch{Issuer: ptr("https://another-issuer.example.com"), ClientSecret: ptr("another-client-secret")}
	update := func(version int64, patch management.AuthProviderPatch) *management.UpdateAuthProviderResponse {
		t.Helper()
		res, err := e.session(t).UpdateAuthProviderWithResponse(t.Context(), slug, &management.UpdateAuthProviderParams{IfMatch: ptr(fmt.Sprintf(`"%d"`, version))}, patch)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}

	// A subject of the new issuer equal to one of the old would sign in as the
	// member who linked it.
	res := update(before.Version, moved)
	problemOf(t, "an issuer changed under identities", res.StatusCode(), res.Body, http.StatusConflict)
	if !strings.Contains(string(res.Body), `"provider_identities_linked"`) {
		t.Errorf("PATCH issuer = %s, want provider_identities_linked", res.Body)
	}
	if after := e.getProvider(t, slug); after.Version != before.Version || *after.Issuer != *before.Issuer {
		t.Errorf("a refused edit changed the provider: %+v", after)
	}
	// What does not name the identity provider's subjects stays editable.
	if res := update(before.Version, management.AuthProviderPatch{DisplayName: ptr("Renamed")}); res.JSON200 == nil {
		t.Fatalf("PATCH display name = %d: %s", res.StatusCode(), res.Body)
	}

	linked := identityAt(t, methodsOf(t, m.b), slug)
	if res, err := m.b.UnlinkMyIdentityWithResponse(t.Context(), linked.Id.String()); err != nil || res.StatusCode() != http.StatusNoContent {
		t.Fatalf("unlinking = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	if res := update(before.Version+1, moved); res.JSON200 == nil {
		t.Errorf("PATCH issuer without identities = %d: %s", res.StatusCode(), res.Body)
	}
}

func TestASAMLProviderWithIdentitiesKeepsItsEntityID(t *testing.T) {
	idp := testkit.StartForgingSAMLIDP(t)
	other := testkit.StartForgingSAMLIDP(t)
	e := start(t)
	p := e.createSAML(t, idp, nil)
	if b, _ := e.samlSignIn(t, idp, p.Slug, "", samlPerson(uniqueEmail())); signedIn(t, b) == nil {
		t.Fatal("the sign-in that links the identity failed")
	}

	res, err := e.session(t).UpdateAuthProviderWithResponse(t.Context(), p.Slug, &management.UpdateAuthProviderParams{IfMatch: ptr(`"1"`)},
		management.AuthProviderPatch{IdpMetadataUrl: ptr(other.MetadataURL)})
	if err != nil {
		t.Fatal(err)
	}
	problemOf(t, "an entity ID changed under identities", res.StatusCode(), res.Body, http.StatusConflict)
	if !strings.Contains(string(res.Body), `"provider_identities_linked"`) {
		t.Errorf("PATCH metadata = %s, want provider_identities_linked", res.Body)
	}
	// Metadata of the same entity is the edit that keeps working.
	res, err = e.session(t).UpdateAuthProviderWithResponse(t.Context(), p.Slug, &management.UpdateAuthProviderParams{IfMatch: ptr(`"1"`)},
		management.AuthProviderPatch{IdpMetadataXml: ptr(idp.Metadata(testkit.SAMLMetadataOptions{}))})
	if err != nil || res.JSON200 == nil {
		t.Errorf("PATCH metadata of the same entity = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
}

func TestLinkingNeedsASessionThatSignedInRecently(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	c := testkit.Clock()
	e := start(t, testkit.WithClock(c))
	slug := e.forged(t, idp, func(p *provider) { p.autoProvision = false })
	m := e.passwordMember(t)

	// A session hijacked for a while would otherwise link the intruder's own
	// account, which then outlives the member's change of password.
	c.Advance(16 * time.Minute)
	res, err := m.b.LinkMyIdentityWithResponse(t.Context(), slug, management.IdentityLinkStart{})
	if err != nil {
		t.Fatal(err)
	}
	problemOf(t, "linking from a session opened 16 minutes ago", res.StatusCode(), res.Body, http.StatusForbidden)
	if !strings.Contains(string(res.Body), `"recent_sign_in_required"`) {
		t.Errorf("POST link = %s, want recent_sign_in_required", res.Body)
	}

	// Signing in again opens a recent session, which links.
	m.b.SignIn(t, m.Email, m.Password)
	c.Advance(14 * time.Minute)
	e.link(t, idp, m.b, slug, "recent-subject", nil)
	if n := len(methodsOf(t, m.b).Identities); n != 1 {
		t.Errorf("%d identities after linking from a recent session, want 1", n)
	}
}
