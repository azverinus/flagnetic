package sso_test

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/infra/in/http/scim"
	"github.com/azverinus/flagnetic/internal/infra/out/password"
	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// creatorsPassword is the password these tests' members are created with: one
// their creator knows.
const creatorsPassword = "orchard-lantern-quiet-7719"

// createdByOwner has the owner of a new project create a member there with a
// password.
func (e env) createdByOwner(t *testing.T) management.Member {
	t.Helper()
	testkit.RecordSecret(creatorsPassword)
	project := e.project(t)
	owner := e.passwordMember(t)
	granted, err := e.session(t).CreateGrantWithResponse(t.Context(), project, management.GrantCreate{Member: owner.ID.Bytes(), Role: "owner"})
	if err != nil || granted.JSON201 == nil {
		t.Fatalf("making an owner = %v, %v: %s", granted.StatusCode(), err, granted.Body)
	}
	res, err := owner.b.InviteProjectMemberWithResponse(t.Context(), project, management.ProjectInvitationCreate{
		Email: uniqueEmail(), DisplayName: "Grace Hopper", Role: "viewer", Password: ptr(creatorsPassword),
	})
	if err != nil || res.JSON201 == nil {
		t.Fatalf("an owner creating a member with a password = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	return res.JSON201.Member
}

func TestAPasswordTheirCreatorSetEndsWhenAProviderLinksTheMemberByEmail(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	corp := e.forged(t, idp, func(p *provider) { p.linkByEmail = true })
	e.mapGroups(t, corp, adminMapping("admins"))
	created := e.createdByOwner(t)

	b := e.forgedPerson(t, idp, corp, created.Email, map[string]any{"groups": []string{"admins"}})

	if me := signedIn(t, b); me.Member.Id != created.Id || !me.Member.InstanceAdmin {
		t.Fatalf("the person signed in as %+v, want the member made instance admin", me.Member)
	}
	res := passwordSignIn(t, e, created.Email, creatorsPassword)
	wantProblem(t, "the owner signing in with the password they set", res.StatusCode(), res.Body, http.StatusUnauthorized, "invalid_credentials")
}

// creatorsWaysIn is what the creator of a member opened with the password they
// set: a session, a personal access token, a passkey and an identity of their
// own at another provider, whose groups gave the member a role.
type creatorsWaysIn struct {
	member management.Member
	b      *testkit.Browser
	token  string
	// other is the provider of the creator's identity, subject whom it knows
	// them as there, and project the one its groups give a role in.
	other, subject, project string
	// reset is the link of a password reset issued while the password worked.
	reset string
}

// openedByCreator has the creator of m open every way in they can, and then
// switches off passkeys and the provider of their identity, whose data stays.
func (e env) openedByCreator(t *testing.T, idp *testkit.ForgingIDP, m management.Member) creatorsWaysIn {
	t.Helper()
	testkit.SwitchOn(t, e.pool, access.FeaturePasskeys)
	w := creatorsWaysIn{member: m, b: testkit.NewBrowser(t, e.srv.URL), other: e.forged(t, idp, nil), subject: "creator-" + m.Email, project: e.project(t)}
	e.mapGroups(t, w.other, projectMapping("eng", w.project, "developer"))
	w.b.SignIn(t, m.Email, creatorsPassword)
	created, err := w.b.CreateMyTokenWithResponse(t.Context(), management.ApiTokenCreate{Name: "kept"})
	if err != nil || created.JSON201 == nil {
		t.Fatalf("POST /me/tokens = %v, %v: %s", created.StatusCode(), err, created.Body)
	}
	w.token = created.JSON201.Value
	testkit.RecordSecret(w.token)
	addPasskey(t, w.b)
	e.link(t, idp, w.b, w.other, w.subject, nil)
	e.signInAsCreator(t, idp, w)
	e.wantGrants(t, w.project, m.Id, management.GrantSourceSso, w.other, "developer")
	issued, err := e.session(t).IssuePasswordResetWithResponse(t.Context(), m.Id.String())
	if err != nil || issued.JSON201 == nil {
		t.Fatalf("issuing a password reset = %v, %v: %s", issued.StatusCode(), err, issued.Body)
	}
	w.reset = issued.JSON201.Url[strings.LastIndex(issued.JSON201.Url, "/")+1:]
	testkit.RecordSecret(w.reset)
	e.wantKept(t, w)

	if res := e.putFeature(t, e.session(t), management.ExperimentalFeatureNamePasskeys, false); res.JSON200 == nil {
		t.Fatalf("switching passkeys off = %d: %s", res.StatusCode(), res.Body)
	}
	e.setEnabled(t, w.other, false)
	return w
}

// signInAsCreator signs the creator in through their own identity, whose email
// is not the member's.
func (e env) signInAsCreator(t *testing.T, idp *testkit.ForgingIDP, w creatorsWaysIn) {
	t.Helper()
	idp.NextClaims(map[string]any{"sub": w.subject, "email": "creator@example.com", "groups": []string{"eng"}})
	if me := signedIn(t, e.signInAs(t, testkit.NewBrowser(t, e.srv.URL), w.other)); me == nil || me.Member.Id != w.member.Id {
		t.Fatalf("the creator's identity signed in %+v, want the member", me)
	}
}

// heldWays counts the passkeys of m and names the providers they hold an
// identity at.
func (e env) heldWays(t *testing.T, m management.Member) (passkeys int, providers []string) {
	t.Helper()
	keys, err := e.admin.ListMemberPasskeysWithResponse(t.Context(), m.Id.String())
	if err != nil || keys.JSON200 == nil {
		t.Fatalf("GET /members/{m}/passkeys = %v, %v: %s", keys.StatusCode(), err, keys.Body)
	}
	methods, err := e.admin.ListMemberIdentitiesWithResponse(t.Context(), m.Id.String())
	if err != nil || methods.JSON200 == nil {
		t.Fatalf("GET /members/{m}/identities = %v, %v: %s", methods.StatusCode(), err, methods.Body)
	}
	for _, i := range methods.JSON200.Identities {
		providers = append(providers, i.Provider)
	}
	return len(keys.JSON200.Items), providers
}

// wantKept fails the test unless everything the creator opened still works.
func (e env) wantKept(t *testing.T, w creatorsWaysIn) {
	t.Helper()
	if got := meStatus(t, w.b); got != http.StatusOK {
		t.Errorf("GET /me in the session opened with the password = %d, want 200", got)
	}
	if res, err := testkit.Client(t, e.srv, w.token).GetMeWithResponse(t.Context()); err != nil || res.StatusCode() != http.StatusOK {
		t.Errorf("GET /me with the token = %v, %v, want 200", res.StatusCode(), err)
	}
	if passkeys, providers := e.heldWays(t, w.member); passkeys != 1 || !slices.Contains(providers, w.other) {
		t.Errorf("the member holds %d passkeys and identities at %v, want the one passkey and the identity at %s", passkeys, providers, w.other)
	}
}

// wantEnded fails the test unless nothing the creator opened is left, and the
// member's identities are at providers alone.
func (e env) wantEnded(t *testing.T, w creatorsWaysIn, providers ...string) {
	t.Helper()
	if got := meStatus(t, w.b); got != http.StatusUnauthorized {
		t.Errorf("GET /me in the session opened with the password = %d, want 401", got)
	}
	if res, err := testkit.Client(t, e.srv, w.token).GetMeWithResponse(t.Context()); err != nil || res.StatusCode() != http.StatusUnauthorized {
		t.Errorf("GET /me with the token = %v, %v, want 401", res.StatusCode(), err)
	}
	if passkeys, held := e.heldWays(t, w.member); passkeys != 0 || !slices.Equal(held, providers) {
		t.Errorf("the member holds %d passkeys and identities at %v, want no passkey and identities at %v", passkeys, held, providers)
	}
	e.wantGrants(t, w.project, w.member.Id, management.GrantSourceSso, w.other)
	if got := e.auditedBefore(t, "passkey.removed", "member_email", w.member.Email); len(got) != 1 {
		t.Errorf("passkey.removed = %v, want one", got)
	}
	if got := e.auditedBefore(t, "identity.unlinked", "member_email", w.member.Email); len(got) != 1 || got[0]["subject"] != w.subject {
		t.Errorf("identity.unlinked = %v, want the creator's", got)
	}
	gone, err := testkit.NewBrowser(t, e.srv.URL).GetPasswordResetWithResponse(t.Context(), w.reset)
	if err != nil || gone.StatusCode() != http.StatusGone {
		t.Errorf("the password reset issued before = %v, %v, want 410", gone.StatusCode(), err)
	}
}

// wantPasswordRefused fails the test when password signs the member in.
func (e env) wantPasswordRefused(t *testing.T, m management.Member, password string) {
	t.Helper()
	res := passwordSignIn(t, e, m.Email, password)
	wantProblem(t, "signing in with the password", res.StatusCode(), res.Body, http.StatusUnauthorized, "invalid_credentials")
}

// entryAbout returns what the one entry of action about m holds in after.
func (e env) entryAbout(t *testing.T, action string, m management.Member) (management.AuditEntry, map[string]any) {
	t.Helper()
	res, err := e.admin.ListAuditEntriesWithResponse(t.Context(), &management.ListAuditEntriesParams{Action: &management.AuditAction{action}})
	if err != nil || res.JSON200 == nil {
		t.Fatalf("GET /audit = %v, %v", res.StatusCode(), err)
	}
	var found []management.AuditEntry
	for _, entry := range res.JSON200.Items {
		if entry.Entity.Id == m.Id.String() {
			found = append(found, entry)
		}
	}
	if len(found) != 1 {
		t.Fatalf("%d %s entries about the member, want 1", len(found), action)
	}
	return found[0], fieldsOf(t, found[0].After)
}

// wantFields fails the test unless after holds want.
func wantFields(t *testing.T, what string, after, want map[string]any) {
	t.Helper()
	for k, v := range want {
		if after[k] != v {
			t.Errorf("%s: %s = %v, want %v (%v)", what, k, after[k], v, after)
		}
	}
}

func TestEverythingOpenedWithTheCreatorsPasswordEndsWhenAProviderLinksTheMember(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := startFresh(t)
	corp := e.forged(t, idp, func(p *provider) { p.linkByEmail = true })
	w := e.openedByCreator(t, idp, e.createdByOwner(t))

	b := e.forgedPerson(t, idp, corp, w.member.Email, nil)

	if me := signedIn(t, b); me == nil || me.Member.Id != w.member.Id {
		t.Fatalf("the sign-in under way opened the session of %+v, want the member's", me)
	}
	e.wantPasswordRefused(t, w.member, creatorsPassword)
	e.wantEnded(t, w, corp)
	entry, after := e.entryAbout(t, "member.updated", w.member)
	if entry.Actor.MemberId == nil || *entry.Actor.MemberId != w.member.Id {
		t.Errorf("member.updated actor = %+v, want the member", entry.Actor)
	}
	// Disabling the provider of the creator's identity ended its session already.
	wantFields(t, "member.updated", after, map[string]any{
		"password_removed": true, "provider": corp, "sessions_revoked": float64(1), "tokens_revoked": float64(1),
		"passkeys_removed": float64(1), "identities_unlinked": float64(1),
	})

	// The provider is how they sign in from now on, and nothing ends again.
	again := e.forgedPerson(t, idp, corp, w.member.Email, nil)
	if meStatus(t, b) != http.StatusOK || signedIn(t, again) == nil {
		t.Error("the next sign-in through the provider ended the session of the first")
	}
	e.entryAbout(t, "member.updated", w.member)
}

// A creator may have linked an account of theirs at the very provider that
// later links the person by email.
func TestTheCreatorsIdentityAtTheProviderThatLinksTheMemberEndsToo(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	corp := e.forged(t, idp, func(p *provider) { p.linkByEmail = true })
	project := e.project(t)
	e.mapGroups(t, corp, projectMapping("owners", project, "owner"), projectMapping("eng", project, "viewer"))
	m := e.createdByOwner(t)
	creator := testkit.NewBrowser(t, e.srv.URL)
	creator.SignIn(t, m.Email, creatorsPassword)
	e.link(t, idp, creator, corp, "creator-"+m.Email, nil)
	idp.NextClaims(map[string]any{"sub": "creator-" + m.Email, "email": uniqueEmail(), "groups": []string{"owners"}})
	e.signInAs(t, testkit.NewBrowser(t, e.srv.URL), corp)
	e.wantGrants(t, project, m.Id, management.GrantSourceSso, corp, "owner")

	b := e.forgedPerson(t, idp, corp, m.Email, map[string]any{"groups": []string{"eng"}})

	if got := methodsOf(t, b); len(got.Identities) != 1 || got.Identities[0].Subject != "sub-"+m.Email || got.Password.Set {
		t.Errorf("the member's ways in = %+v, want the person's identity alone", got)
	}
	e.wantGrants(t, project, m.Id, management.GrantSourceSso, corp, "viewer")
	idp.NextClaims(map[string]any{"sub": "creator-" + m.Email, "email": "creator@elsewhere.example"})
	outside := testkit.NewBrowser(t, e.srv.URL)
	if v := e.signIn(t, outside, corp, "", e.opts()); signedIn(t, outside) != nil {
		t.Errorf("the creator's account still signs in, ending at %s", v.URL)
	}
}

func TestAPasswordTheirCreatorSetEndsWhenADirectoryAdoptsTheMember(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	for name, active := range map[string]bool{"active": true, "inactive": false} {
		t.Run(name, func(t *testing.T) {
			e := startFresh(t)
			corp := e.forged(t, idp, func(p *provider) { p.linkByEmail = true })
			e.mapGroups(t, corp, adminMapping("admins"))
			directory := e.scimClient(t, corp)
			w := e.openedByCreator(t, idp, e.createdByOwner(t))

			res, err := directory.CreateUserWithApplicationScimPlusJSONBodyWithResponse(t.Context(), scim.User{UserName: &w.member.Email, Active: &active})
			if err != nil || res.ApplicationscimJSON201 == nil || *res.ApplicationscimJSON201.Id != w.member.Id {
				t.Fatalf("adopting the member = %v, %v: %s", res.StatusCode(), err, res.Body)
			}

			e.wantEnded(t, w)
			entry, after := e.entryAbout(t, "member.adopted", w.member)
			if entry.Actor.Kind != management.ActorKindScim {
				t.Errorf("member.adopted actor = %+v, want the SCIM token", entry.Actor)
			}
			wantFields(t, "member.adopted", after, map[string]any{
				"provider": corp, "password_removed": true, "sessions_revoked": float64(1), "tokens_revoked": float64(1),
				"passkeys_removed": float64(1), "identities_unlinked": float64(1),
			})
			e.wantPasswordRefused(t, w.member, creatorsPassword)
			if !active {
				return
			}
			group, err := directory.CreateGroupWithApplicationScimPlusJSONBodyWithResponse(t.Context(), scim.Group{
				DisplayName: new("admins"), Members: &[]scim.ResourceRef{{Value: w.member.Id.String()}},
			})
			if err != nil || group.StatusCode() != http.StatusCreated {
				t.Fatalf("creating the group = %v, %v: %s", group.StatusCode(), err, group.Body)
			}
			b := e.forgedPerson(t, idp, corp, w.member.Email, nil)
			if me := signedIn(t, b); me.Member.Id != w.member.Id || !me.Member.InstanceAdmin {
				t.Errorf("the person signed in as %+v, want the member made instance admin", me.Member)
			}
			e.wantPasswordRefused(t, w.member, creatorsPassword)
		})
	}
}

// changeTo changes the password of the member signed in in b.
func changeTo(t *testing.T, b *testkit.Browser, password string) {
	t.Helper()
	testkit.RecordSecret(password)
	res, err := b.ChangeMyPasswordWithResponse(t.Context(), management.PasswordChange{CurrentPassword: creatorsPassword, NewPassword: password})
	if err != nil || res.StatusCode() != http.StatusNoContent {
		t.Fatalf("POST /me/password = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
}

func TestAMemberWhoChangedTheirCreatorsPasswordKeepsItWhenAProviderTakesThemOver(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	const chosen = "meadow-copper-window-3308"
	for name, takeOver := range map[string]func(t *testing.T, e env, corp string, m management.Member){
		"linked by email": func(t *testing.T, e env, corp string, m management.Member) {
			e.forgedPerson(t, idp, corp, m.Email, nil)
		},
		"adopted": func(t *testing.T, e env, corp string, m management.Member) {
			res, err := e.scimClient(t, corp).CreateUserWithApplicationScimPlusJSONBodyWithResponse(t.Context(), scim.User{UserName: &m.Email})
			if err != nil || res.StatusCode() != http.StatusCreated {
				t.Fatalf("adopting the member = %v, %v: %s", res.StatusCode(), err, res.Body)
			}
			if _, after := e.entryAbout(t, "member.adopted", m); after["password_removed"] != nil || after["sessions_revoked"] != nil {
				t.Errorf("member.adopted after = %v, want nothing ended", after)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			e := startFresh(t)
			corp := e.forged(t, idp, func(p *provider) { p.linkByEmail = true })
			w := e.openedByCreator(t, idp, e.createdByOwner(t))
			changeTo(t, w.b, chosen)

			takeOver(t, e, corp, w.member)

			e.wantKept(t, w)
			if res := passwordSignIn(t, e, w.member.Email, chosen); res.JSON200 == nil {
				t.Errorf("signing in with the password the member chose = %d: %s", res.StatusCode(), res.Body)
			}
		})
	}
}

func TestSigningInThroughAnIdentityLinkedInTheSettingsEndsTheCreatorsPassword(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := startFresh(t)
	corp := e.forged(t, idp, nil)
	e.mapGroups(t, corp, adminMapping("admins"))
	w := e.openedByCreator(t, idp, e.createdByOwner(t))
	person := map[string]any{"sub": "sub-" + w.member.Email, "email": w.member.Email}
	e.linkClaiming(t, idp, w.b, corp, person, nil)
	// Linking gives nothing yet, and ends nothing.
	e.wantKept(t, w)

	// The provider does not vouch for an address it has not verified.
	idp.NextClaims(map[string]any{"sub": person["sub"], "email": w.member.Email, "email_verified": false})
	e.signInAs(t, testkit.NewBrowser(t, e.srv.URL), corp)
	e.wantKept(t, w)

	b := e.forgedPerson(t, idp, corp, w.member.Email, map[string]any{"groups": []string{"admins"}})

	if me := signedIn(t, b); me == nil || me.Member.Id != w.member.Id || !me.Member.InstanceAdmin {
		t.Fatalf("the person signed in as %+v, want the member made instance admin", me)
	}
	e.wantPasswordRefused(t, w.member, creatorsPassword)
	e.wantEnded(t, w, corp)
	_, after := e.entryAbout(t, "member.updated", w.member)
	wantFields(t, "member.updated", after, map[string]any{"password_removed": true, "provider": corp, "identities_unlinked": float64(1)})
}

func TestRemovingTheCreatorsPasswordKeepsNothingOpenedWithItPastLinking(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := startFresh(t)
	corp := e.forged(t, idp, func(p *provider) { p.linkByEmail = true })
	w := e.openedByCreator(t, idp, e.createdByOwner(t))
	e.setEnabled(t, w.other, true)
	if res, err := w.b.RemoveMyPasswordWithResponse(t.Context()); err != nil || res.StatusCode() != http.StatusNoContent {
		t.Fatalf("DELETE /me/password = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	e.wantKept(t, w)

	e.forgedPerson(t, idp, corp, w.member.Email, nil)

	e.wantEnded(t, w, corp)
	if _, after := e.entryAbout(t, "member.updated", w.member); after["password_removed"] != nil || after["passkeys_removed"] != float64(1) {
		t.Errorf("member.updated after = %v, want the passkey removed and no password", after)
	}
}

// Passkeys and identities outlive a deactivation, and a member none of them
// signs in by then is invited again. The password they accept with ends none of
// what the creator opened, so the provider still has to.
func TestAcceptingAnInvitationAfterAReactivationKeepsNothingOfTheCreatorsPastLinking(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	const chosen = "meadow-copper-window-3308"
	testkit.RecordSecret(chosen)
	e := startFresh(t)
	corp := e.forged(t, idp, func(p *provider) { p.linkByEmail = true })
	w := e.openedByCreator(t, idp, e.createdByOwner(t))
	e.setEnabled(t, w.other, true)
	if res, err := w.b.RemoveMyPasswordWithResponse(t.Context()); err != nil || res.StatusCode() != http.StatusNoContent {
		t.Fatalf("DELETE /me/password = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	e.setEnabled(t, w.other, false)
	if res, err := e.admin.DeactivateMemberWithResponse(t.Context(), w.member.Id.String()); err != nil || res.StatusCode() != http.StatusOK {
		t.Fatalf("deactivating = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	back, err := e.session(t).ReactivateMemberWithResponse(t.Context(), w.member.Id.String())
	if err != nil || back.JSON200 == nil || back.JSON200.Invitation == nil || back.JSON200.Invitation.Url == nil {
		t.Fatalf("reactivating a member with no usable way in = %v, %v: %s", back.StatusCode(), err, back.Body)
	}
	link := *back.JSON200.Invitation.Url
	invitation := link[strings.LastIndex(link, "/")+1:]
	testkit.RecordSecret(invitation)
	accepted, err := testkit.NewBrowser(t, e.srv.URL).AcceptInvitationWithResponse(t.Context(), invitation, management.InvitationAcceptance{Password: chosen})
	if err != nil || accepted.JSON200 == nil {
		t.Fatalf("accepting the invitation = %v, %v: %s", accepted.StatusCode(), err, accepted.Body)
	}

	e.forgedPerson(t, idp, corp, w.member.Email, nil)

	e.wantEnded(t, w, corp)
}

// completeReset completes the password reset with secret, and returns the
// browser it signed in.
func (e env) completeReset(t *testing.T, secret, password string) *testkit.Browser {
	t.Helper()
	testkit.RecordSecret(password)
	b := testkit.NewBrowser(t, e.srv.URL)
	res, err := b.CompletePasswordResetWithResponse(t.Context(), secret, management.PasswordResetCompletion{Password: password})
	if err != nil || res.JSON200 == nil {
		t.Fatalf("completing the password reset = %v, %v: %s", res.StatusCode(), err, res.Body)
	}
	return b
}

func TestAPasswordResetEndsEverythingOpenedWithTheCreatorsPassword(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	const chosen = "meadow-copper-window-3308"
	e := startFresh(t)
	corp := e.forged(t, idp, func(p *provider) { p.linkByEmail = true })
	w := e.openedByCreator(t, idp, e.createdByOwner(t))

	b := e.completeReset(t, w.reset, chosen)

	e.wantPasswordRefused(t, w.member, creatorsPassword)
	e.wantEnded(t, w)
	_, after := e.entryAbout(t, "password.reset", w.member)
	wantFields(t, "password.reset", after, map[string]any{
		"email": w.member.Email, "sessions_revoked": float64(1), "tokens_revoked": float64(1), "passkeys_removed": float64(1), "identities_unlinked": float64(1),
	})

	// The password is the member's own now: linking leaves it.
	e.forgedPerson(t, idp, corp, w.member.Email, nil)
	if meStatus(t, b) != http.StatusOK {
		t.Error("linking ended the session the password reset opened")
	}
	if res := passwordSignIn(t, e, w.member.Email, chosen); res.JSON200 == nil {
		t.Errorf("signing in with the password the member chose = %d: %s", res.StatusCode(), res.Body)
	}
}

func TestAPasswordResetOfAMemberWhoChoseTheirPasswordEndsTheirSessionsAlone(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := startFresh(t)
	w := e.openedByCreator(t, idp, e.createdByOwner(t))
	changeTo(t, w.b, "meadow-copper-window-3308")
	issued, err := e.session(t).IssuePasswordResetWithResponse(t.Context(), w.member.Id.String())
	if err != nil || issued.JSON201 == nil {
		t.Fatalf("issuing a password reset = %v, %v: %s", issued.StatusCode(), err, issued.Body)
	}
	secret := issued.JSON201.Url[strings.LastIndex(issued.JSON201.Url, "/")+1:]
	testkit.RecordSecret(secret)

	w.b = e.completeReset(t, secret, "harbour-lantern-quiet-4410")

	e.wantKept(t, w)
	if _, after := e.entryAbout(t, "password.reset", w.member); len(after) != 2 || after["sessions_revoked"] != float64(1) {
		t.Errorf("password.reset after = %v, want the email and the one session revoked", after)
	}
}

// A sign-in stores the password hashed anew when the hashing parameters
// changed since: it is still the creator's password.
func TestHashingTheCreatorsPasswordAnewAtASignInLeavesItTheirs(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	e := start(t)
	corp := e.forged(t, idp, func(p *provider) { p.linkByEmail = true })
	m := e.createdByOwner(t)
	other := password.DefaultParams
	other.Time++
	store := pgaccess.NewStore(e.pool)
	upgraded := appaccess.NewSignIn(appaccess.SignInDeps{
		Tx: postgres.NewTransactor(e.pool), Store: store, Settings: store, Hasher: password.NewHasher(other), Audit: testkit.Record(e.pool),
		Clock: clock.System{}, IDs: id.NewSource(clock.System{}), Random: rand.Reader, Key: make([]byte, 32),
	})
	if _, err := upgraded.Handle(t.Context(), appaccess.SignInCommand{
		Email: m.Email, Password: secret.New(creatorsPassword), ClientIP: netip.MustParseAddr("2001:db8::7"),
	}); err != nil {
		t.Fatalf("signing in with other hashing parameters: %v", err)
	}

	e.forgedPerson(t, idp, corp, m.Email, nil)

	e.wantPasswordRefused(t, m, creatorsPassword)
}

// Ending a member's sessions with their other ways in holds the member. A
// request authenticated before it, which waits for the member meanwhile, must
// not open a new way in right after.
func TestARequestWaitingWhileItsSessionEndsOpensNoNewWayIn(t *testing.T) {
	idp := testkit.StartForgingIDP(t)
	for name, request := range map[string]func(t *testing.T, e env, b *testkit.Browser) (send func() string, want string){
		"personal access token": func(t *testing.T, _ env, b *testkit.Browser) (func() string, string) {
			return func() string {
				res, err := b.CreateMyTokenWithResponse(t.Context(), management.ApiTokenCreate{Name: "late"})
				if err != nil {
					return err.Error()
				}
				return codeIn(res.Body)
			}, "session_expired"
		},
		"passkey": func(t *testing.T, _ env, b *testkit.Browser) (func() string, string) {
			begun, err := b.BeginMyPasskeyRegistrationWithResponse(t.Context())
			if err != nil || begun.JSON200 == nil {
				t.Fatalf("POST /me/passkeys/options = %v, %v", begun.StatusCode(), err)
			}
			created := testkit.NewSyncedAuthenticator(publicURL).Create(t, *begun.JSON200)
			return func() string {
				res, err := b.RegisterMyPasskeyWithResponse(t.Context(), management.PasskeyCreate{Credential: created})
				if err != nil {
					return err.Error()
				}
				return codeIn(res.Body)
			}, "session_expired"
		},
		"identity": func(t *testing.T, e env, b *testkit.Browser) (func() string, string) {
			slug := e.forged(t, idp, nil)
			idp.NextClaims(map[string]any{"sub": "late-" + slug, "email": uniqueEmail()})
			res, err := b.LinkMyIdentityWithResponse(t.Context(), slug, management.IdentityLinkStart{})
			if err != nil || res.JSON200 == nil {
				t.Fatalf("POST /me/identities/%s/link = %v, %v: %s", slug, res.StatusCode(), err, res.Body)
			}
			o := e.opts()
			o.Stop = func(u *url.URL) bool { return strings.HasPrefix(u.Path, "/sso/complete/") }
			completion := b.Visit(t, res.JSON200.StartUrl, o).URL.String()
			return func() string { return b.Visit(t, completion, e.opts()).Query("error") }, "attempt_mismatch"
		},
	} {
		t.Run(name, func(t *testing.T) {
			e := startIsolated(t)
			testkit.SwitchOn(t, e.pool, access.FeaturePasskeys)
			m := e.passwordMember(t)
			send, want := request(t, e.env, m.b)
			store := pgaccess.NewStore(e.pool)
			var (
				wg  sync.WaitGroup
				got string
			)
			err := postgres.NewTransactor(e.pool).Within(t.Context(), func(ctx context.Context) error {
				if _, _, err := store.LockMember(ctx, m.ID); err != nil {
					return err
				}
				wg.Go(func() { got = send() })
				testkit.WaitForLockWaits(t, e.pool, 1)
				_, err := store.RevokeMemberSessions(ctx, m.ID, time.Now())
				return err
			})
			wg.Wait()
			if err != nil {
				t.Fatal(err)
			}
			if got != want {
				t.Errorf("the request that waited was answered %q, want %q", got, want)
			}
			b := testkit.NewBrowser(t, e.srv.URL)
			b.SignIn(t, m.Email, m.Password)
			tokens, err := b.ListMyTokensWithResponse(t.Context())
			if err != nil || tokens.JSON200 == nil || len(tokens.JSON200.Items) != 0 {
				t.Errorf("GET /me/tokens = %v, %s, want none", err, tokens.Body)
			}
			if methods := methodsOf(t, b); len(methods.Identities) != 0 {
				t.Errorf("identities = %+v, want none", methods.Identities)
			}
		})
	}
}

// codeIn returns the code of the problem body holds, "" for none.
func codeIn(body []byte) string {
	var p struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(body, &p)
	return p.Code
}
