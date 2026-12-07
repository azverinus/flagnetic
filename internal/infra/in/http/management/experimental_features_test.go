package management_test

import (
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/identity"
	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	pgidentity "github.com/azverinus/flagnetic/internal/infra/out/postgres/identity"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/testkit"
)

var everyFeature = []management.ExperimentalFeatureName{
	management.ExperimentalFeatureNamePasskeys, management.ExperimentalFeatureNameGithub, management.ExperimentalFeatureNameGoogle,
	management.ExperimentalFeatureNameYandex, management.ExperimentalFeatureNameOauth2,
}

func experimentalFeatures(t *testing.T, c *management.ClientWithResponses) []management.ExperimentalFeature {
	t.Helper()
	res := do(c.ListExperimentalFeaturesWithResponse(t.Context()))
	if res.JSON200 == nil {
		t.Fatalf("GET /instance/experimental-features = %d: %s", res.StatusCode(), res.Body)
	}
	return res.JSON200.Items
}

func putFeature(t *testing.T, c *management.ClientWithResponses, feature string, enabled bool) *management.SwitchExperimentalFeatureResponse {
	t.Helper()
	return do(c.SwitchExperimentalFeatureWithResponse(t.Context(), feature, management.ExperimentalFeatureSwitch{Enabled: enabled}))
}

// switchPasskeys switches passkeys through c, failing unless it works.
func switchPasskeys(t *testing.T, c *management.ClientWithResponses, enabled bool) management.ExperimentalFeature {
	t.Helper()
	res := putFeature(t, c, "passkeys", enabled)
	if res.JSON200 == nil || res.JSON200.Enabled != enabled {
		t.Fatalf("switching passkeys to %t = %d: %s", enabled, res.StatusCode(), res.Body)
	}
	return *res.JSON200
}

func featuresOfMe(t *testing.T, c *management.ClientWithResponses) []management.ExperimentalFeatureName {
	t.Helper()
	res := do(c.GetMeWithResponse(t.Context()))
	if res.JSON200 == nil {
		t.Fatalf("GET /me = %d: %s", res.StatusCode(), res.Body)
	}
	return res.JSON200.ExperimentalFeatures
}

// wantPasskeysOff fails unless p refused an operation because passkeys are
// switched off.
func wantPasskeysOff(t *testing.T, name string, status int, body []byte, p *management.Problem) {
	t.Helper()
	refusedWith(t, name, status, body, p, "experimental_feature_disabled", "", "")
	if p != nil && (status != http.StatusForbidden || p.Feature == nil || *p.Feature != "passkeys") {
		t.Errorf("%s: %d %s, want 403 naming the feature", name, status, body)
	}
}

func TestAnExperimentalFeatureIsOffUntilAnInstanceAdminSwitchesItOn(t *testing.T) {
	in := startSMTPInstance(t, nil)
	admin := in.session(t)
	member := signedIn(t, in.srv, testkit.NewMember(t, in.pool)).ClientWithResponses
	want := make([]management.ExperimentalFeature, len(everyFeature))
	for i, f := range everyFeature {
		want[i] = management.ExperimentalFeature{Feature: f}
	}
	if got := experimentalFeatures(t, admin); !reflect.DeepEqual(got, want) {
		t.Errorf("a fresh instance's features = %+v, want %+v", got, want)
	}
	if got := featuresOfMe(t, member); got == nil || len(got) != 0 {
		t.Errorf("GET /me on a fresh instance names %v, want an empty list", got)
	}

	// Switched on in another order than they are listed in.
	for i, f := range slices.Backward(everyFeature) {
		want[i].Enabled = true
		if res := putFeature(t, admin, string(f), true); res.JSON200 == nil || *res.JSON200 != want[i] {
			t.Fatalf("switching %s on = %d: %s", f, res.StatusCode(), res.Body)
		}
	}
	if got := experimentalFeatures(t, in.admin); !reflect.DeepEqual(got, want) {
		t.Errorf("features = %+v, want %+v", got, want)
	}
	for who, c := range map[string]*management.ClientWithResponses{"a member": member, "an API token": in.admin} {
		if got := featuresOfMe(t, c); !slices.Equal(got, everyFeature) {
			t.Errorf("GET /me of %s names %v, want %v", who, got, everyFeature)
		}
	}

	if res := putFeature(t, admin, "google", false); res.JSON200 == nil || res.JSON200.Enabled {
		t.Fatalf("switching google off = %d: %s", res.StatusCode(), res.Body)
	}
	if got := featuresOfMe(t, member); slices.Contains(got, management.ExperimentalFeatureNameGoogle) || len(got) != len(everyFeature)-1 {
		t.Errorf("GET /me names %v, want all but google", got)
	}
	putFeature(t, admin, "google", false) // off already: nothing changes
	for action, before := range map[string]bool{"experimental_feature.enabled": false, "experimental_feature.disabled": true} {
		entries := in.auditOf(t, action, "google")
		if len(entries) != 1 {
			t.Errorf("%d %s entries of google, want 1", len(entries), action)
			continue
		}
		if e := entries[0]; e.Entity.Kind != "experimental_feature" || !reflect.DeepEqual(e.Before, any(map[string]any{"enabled": before})) ||
			!reflect.DeepEqual(e.After, any(map[string]any{"enabled": !before})) {
			t.Errorf("%s = %+v, want the feature before and after", action, e)
		}
	}
}

func TestOnlyAnInstanceAdminsSessionSwitchesAnExperimentalFeature(t *testing.T) {
	in := startSMTPInstance(t, nil)
	member := signedIn(t, in.srv, testkit.NewMember(t, in.pool)).ClientWithResponses
	list := do(member.ListExperimentalFeaturesWithResponse(t.Context()))
	refusedWith(t, "a member lists", list.StatusCode(), list.Body, list.ApplicationproblemJSON403, "forbidden", "", "")
	res := putFeature(t, member, "passkeys", true)
	refusedWith(t, "a member switches", res.StatusCode(), res.Body, res.ApplicationproblemJSON403, "forbidden", "", "")
	res = putFeature(t, in.admin, "passkeys", true)
	refusedWith(t, "an API token switches", res.StatusCode(), res.Body, res.ApplicationproblemJSON403, "session_required", "", "")
	res = putFeature(t, in.session(t), "teleport", true)
	refusedWith(t, "an unknown feature", res.StatusCode(), res.Body, res.ApplicationproblemJSON404, "not_found", "", "")
	if got := featuresOfMe(t, member); len(got) != 0 {
		t.Errorf("features on after the refusals: %v, want none", got)
	}
}

func TestAnExperimentalFeatureSwitchedOnIsOnAtAnotherReplica(t *testing.T) {
	in := startSMTPInstance(t, nil)
	other := testkit.StartServer(t, testkit.WithPool(in.pool), testkit.WithBaseURL(smtpBaseURL), testkit.WithClock(testkit.Clock()))
	other.AwaitListening(t, pgaccess.AuthSettingsChannel)
	there := signedIn(t, other, testkit.NewMember(t, in.pool)).ClientWithResponses
	if got := featuresOfMe(t, there); len(got) != 0 {
		t.Fatalf("features on before the switch: %v", got)
	}
	switchPasskeys(t, in.session(t), true)
	if !testkit.Eventually(10*time.Second, func() bool { return len(featuresOfMe(t, there)) == 1 }) {
		t.Fatal("the other replica never applied the switch")
	}
}

func TestEveryPasskeyOperationIsRefusedWhilePasskeysAreOff(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	adminBrowser := signedIn(t, in.srv, in.member)
	m := testkit.NewMember(t, in.pool)
	b, device := signedIn(t, in.srv, m), testkit.NewSyncedAuthenticator(smtpBaseURL)
	held := registerPasskey(t, b, device, "Laptop")
	registration := testkit.NewSyncedAuthenticator(smtpBaseURL).Create(t, beginRegistration(t, b))
	outside := testkit.NewBrowser(t, in.srv.URL)
	signIn := device.Get(t, beginPasskeySignIn(t, outside))
	invited := do(adminBrowser.InviteMemberWithResponse(t.Context(), management.MemberInvite{Email: "grace@example.com", DisplayName: "Grace"}))
	if invited.JSON201 == nil {
		t.Fatalf("POST /members = %d: %s", invited.StatusCode(), invited.Body)
	}
	recordLink(t, invited.JSON201)
	link := *invited.JSON201.Invitation.Url
	joining := testkit.NewSyncedAuthenticator(smtpBaseURL).Create(t, beginJoining(t, outside, link))
	proof := device.Get(t, beginReauthentication(t, b))
	switchPasskeys(t, adminBrowser.ClientWithResponses, false)

	list := do(b.ListMyPasskeysWithResponse(t.Context()))
	wantPasskeysOff(t, "list", list.StatusCode(), list.Body, list.ApplicationproblemJSON403)
	begin := do(b.BeginMyPasskeyRegistrationWithResponse(t.Context()))
	wantPasskeysOff(t, "options", begin.StatusCode(), begin.Body, begin.ApplicationproblemJSON403)
	register := finishRegistration(t, b, registration, nil)
	wantPasskeysOff(t, "register", register.StatusCode(), register.Body, register.ApplicationproblemJSON403)
	rename := do(b.RenameMyPasskeyWithResponse(t.Context(), held.Id.String(), management.PasskeyUpdate{Name: "Desk"}))
	wantPasskeysOff(t, "rename", rename.StatusCode(), rename.Body, rename.ApplicationproblemJSON403)
	remove := do(b.RemoveMyPasskeyWithResponse(t.Context(), held.Id.String()))
	wantPasskeysOff(t, "remove", remove.StatusCode(), remove.Body, remove.ApplicationproblemJSON403)
	proofBegin := do(b.BeginReauthenticationWithResponse(t.Context()))
	wantPasskeysOff(t, "options to re-authenticate", proofBegin.StatusCode(), proofBegin.Body, proofBegin.ApplicationproblemJSON403)
	proved := answerReauthentication(t, b, proof)
	wantPasskeysOff(t, "re-authenticate", proved.StatusCode(), proved.Body, proved.ApplicationproblemJSON403)

	signInBegin := do(outside.BeginPasskeySignInWithResponse(t.Context(), management.PasskeySignInStart{}))
	wantPasskeysOff(t, "options to sign in", signInBegin.StatusCode(), signInBegin.Body, signInBegin.ApplicationproblemJSON403)
	signedInBy := answerPasskeySignIn(t, outside, signIn)
	wantPasskeysOff(t, "sign in", signedInBy.StatusCode(), signedInBy.Body, signedInBy.ApplicationproblemJSON403)
	if methods := do(outside.GetAuthMethodsWithResponse(t.Context(), nil)); methods.JSON200 == nil || methods.JSON200.PasskeySignInAvailable {
		t.Errorf("GET /auth/methods = %d %s, want no passkey sign-in", methods.StatusCode(), methods.Body)
	}
	if got := opened(t, in.srv, link); got.JSON200 == nil || got.JSON200.PasskeyAllowed || !got.JSON200.PasswordAllowed {
		t.Errorf("the invitation = %d %s, want a password allowed and no passkey", got.StatusCode(), got.Body)
	}
	joinBegin := do(outside.BeginInvitationPasskeyWithResponse(t.Context(), secretOf(link), management.InvitationPasskeyStart{}))
	wantPasskeysOff(t, "options to join", joinBegin.StatusCode(), joinBegin.Body, joinBegin.ApplicationproblemJSON403)
	joined := acceptWithPasskey(t, outside, link, joining, nil)
	wantPasskeysOff(t, "join", joined.StatusCode(), joined.Body, joined.ApplicationproblemJSON403)
	wantStillInvited(t, in.srv, link, "a passkey refused")
}

func TestAnInstanceAdminStillListsAndRemovesAMembersPasskeysWhilePasskeysAreOff(t *testing.T) {
	c := testkit.Clock()
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys(), testkit.WithClock(c)})
	admin := signedIn(t, in.srv, in.member)
	m := testkit.NewMember(t, in.pool)
	b := signedIn(t, in.srv, m)
	first := registerPasskey(t, b, testkit.NewSyncedAuthenticator(smtpBaseURL), "Laptop")
	registerPasskey(t, b, testkit.NewSyncedAuthenticator(smtpBaseURL), "Phone")
	own := registerPasskey(t, admin, testkit.NewSyncedAuthenticator(smtpBaseURL), "Desk")
	switchPasskeys(t, admin.ClientWithResponses, false)

	held := func() []string {
		t.Helper()
		res := do(admin.ListMemberPasskeysWithResponse(t.Context(), m.ID.String()))
		if res.JSON200 == nil {
			t.Fatalf("GET /members/{member}/passkeys = %d: %s", res.StatusCode(), res.Body)
		}
		return passkeyNames(res.JSON200.Items)
	}
	if got := held(); !slices.Equal(got, []string{"Laptop", "Phone"}) {
		t.Errorf("the member's passkeys = %v, want both", got)
	}
	if res := do(admin.RemoveMemberPasskeyWithResponse(t.Context(), m.ID.String(), first.Id.String())); res.StatusCode() != http.StatusNoContent {
		t.Errorf("removing one = %d %s, want 204", res.StatusCode(), res.Body)
	}
	if got := held(); !slices.Equal(got, []string{"Phone"}) {
		t.Errorf("the member's passkeys = %v, want the other", got)
	}
	if res := do(admin.RemoveMemberPasskeysWithResponse(t.Context(), m.ID.String())); res.StatusCode() != http.StatusNoContent || len(held()) != 0 {
		t.Errorf("removing all = %d %s, want 204 and none left", res.StatusCode(), res.Body)
	}
	// Their own go by the rules of /me/passkeys, wherever they are removed, and
	// a session left open is not sent to re-authenticate for nothing.
	c.Advance(access.RecentAuthentication + time.Minute)
	res := do(admin.RemoveMemberPasskeyWithResponse(t.Context(), in.member.ID.String(), own.Id.String()))
	wantPasskeysOff(t, "the admin's own", res.StatusCode(), res.Body, res.ApplicationproblemJSON403)
}

func TestNobodyIsAskedForAPasskeyWhilePasskeysAreOffAndEverybodyIsAgainOnceTheyAreOn(t *testing.T) {
	c := testkit.Clock()
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys(), testkit.WithClock(c)})
	keeper := in.requirePasskeys(t, management.PasskeyRequirementEveryone)
	holder, holderDevice := testkit.NewMember(t, in.pool), testkit.NewSyncedAuthenticator(smtpBaseURL)
	enrolling := testkit.NewBrowser(t, in.srv.URL)
	givePassword(t, enrolling, holder.Email, holder.Password, owesEnrolment)
	enrolWith(t, enrolling, holderDevice)
	covered := testkit.NewMember(t, in.pool)

	switchPasskeys(t, keeper, false)
	for who, m := range map[string]testkit.Member{"who holds a passkey": holder, "of whom one is required": covered} {
		b := signedIn(t, in.srv, m)
		if got := currentOf(t, mySessions(t, b)); got.SecondFactor != nil {
			t.Errorf("the session of a member %s = %+v, want no second factor", who, got)
		}
		c.Advance(access.RecentAuthentication + time.Minute)
		if res := reauthenticate(t, b, m.Password); res.StatusCode() != http.StatusNoContent {
			t.Errorf("the password of a member %s re-authenticates = %d %s, want 204", who, res.StatusCode(), res.Body)
		}
	}
	if got := getSettings(t, in.admin); *got.PasskeyRequired != management.PasskeyRequirementEveryone || !*got.PasskeySignInEnabled {
		t.Errorf("settings while passkeys are off = %+v, want those stored", got)
	}

	switchPasskeys(t, in.session(t), true)
	confirmedIn(t, in.srv, holder, holderDevice)
	givePassword(t, testkit.NewBrowser(t, in.srv.URL), covered.Email, covered.Password, owesEnrolment)
	alone := testkit.NewBrowser(t, in.srv.URL)
	if res := answerPasskeySignIn(t, alone, holderDevice.Get(t, beginPasskeySignIn(t, alone))); res.JSON200 == nil {
		t.Errorf("the passkey from before = %d %s, want it to sign in", res.StatusCode(), res.Body)
	}
}

func TestSwitchingPasskeysOffEndsWhatTheyOpenedAndWhatWaitsForThem(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	m, device := testkit.NewMember(t, in.pool), testkit.NewSyncedAuthenticator(smtpBaseURL)
	byPassword := signedIn(t, in.srv, m)
	registerPasskey(t, byPassword, device, "Laptop")
	confirmed := confirmedIn(t, in.srv, m, device)
	byPasskey := testkit.NewBrowser(t, in.srv.URL)
	if res := answerPasskeySignIn(t, byPasskey, device.Get(t, beginPasskeySignIn(t, byPasskey))); res.JSON200 == nil {
		t.Fatalf("signing in = %d %s, want 200", res.StatusCode(), res.Body)
	}
	pending := testkit.NewBrowser(t, in.srv.URL)
	givePassword(t, pending, m.Email, m.Password, owesSecondFactor)
	answer := device.Get(t, beginSecondFactor(t, pending))

	if got := switchPasskeys(t, in.session(t), false); got.Members != 1 || got.MembersWithoutOtherWayIn != 0 {
		t.Errorf("the feature as switched = %+v, want its one member, who holds a password", got)
	}
	if code, problem := meStatus(t, byPasskey); code != http.StatusUnauthorized {
		t.Errorf("the session a passkey opened = %d %s, want 401", code, problem)
	}
	wantSignedIn(t, byPassword, "the session a password opened")
	wantSignedIn(t, confirmed, "the session a password opened and a passkey confirmed")
	res := answerSecondFactor(t, pending, answer)
	refusedWith(t, "the pending sign-in", res.StatusCode(), res.Body, res.ApplicationproblemJSON401, "sign_in_expired", "", "")
	wantExpired(t, "the pending sign-in", pending)
	entries := in.auditOf(t, "experimental_feature.disabled", "passkeys")
	if len(entries) != 1 || !reflect.DeepEqual(entries[0].After, any(map[string]any{"enabled": false, "sessions_revoked": float64(1)})) {
		t.Errorf("experimental_feature.disabled = %+v, want one that ended one session", entries)
	}

	// Nothing of it was deleted, so it goes on where it stopped.
	switchPasskeys(t, in.session(t), true)
	confirmWith(t, pending, device)
	wantSignedIn(t, pending, "the pending sign-in once passkeys are on again")
}

func TestAPasskeyIsNoUsableWayInWhilePasskeysAreOff(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	b := signedIn(t, in.srv, testkit.NewMember(t, in.pool))
	registerPasskey(t, b, testkit.NewSyncedAuthenticator(smtpBaseURL), "Laptop")
	switchPasskeys(t, in.session(t), false)
	res := do(b.RemoveMyPasswordWithResponse(t.Context()))
	refusedWith(t, "removing the password", res.StatusCode(), res.Body, res.ApplicationproblemJSON409, "last_auth_method", "", "")
	switchPasskeys(t, in.session(t), true)
	if res = do(b.RemoveMyPasswordWithResponse(t.Context())); res.StatusCode() != http.StatusNoContent {
		t.Errorf("removing the password once passkeys are on = %d %s, want 204", res.StatusCode(), res.Body)
	}
}

func TestSwitchingPasskeysOffTakesARecentSignIn(t *testing.T) {
	c := testkit.Clock()
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys(), testkit.WithClock(c)})
	b := signedIn(t, in.srv, in.member)
	c.Advance(access.RecentAuthentication + time.Minute)
	res := putFeature(t, b.ClientWithResponses, "passkeys", false)
	refusedWith(t, "a stale session", res.StatusCode(), res.Body, res.ApplicationproblemJSON403, "reauthentication_required", "", "")
	for _, enabled := range []bool{true, false} {
		if res = putFeature(t, b.ClientWithResponses, "github", enabled); res.JSON200 == nil {
			t.Errorf("another feature to %t from a stale session = %d %s, want 200", enabled, res.StatusCode(), res.Body)
		}
	}
	if res = putFeature(t, b.ClientWithResponses, "passkeys", true); res.JSON200 == nil {
		t.Errorf("passkeys left on from a stale session = %d %s, want 200", res.StatusCode(), res.Body)
	}
	if proved := reauthenticate(t, b, in.member.Password); proved.StatusCode() != http.StatusNoContent {
		t.Fatalf("re-authenticating = %d %s", proved.StatusCode(), proved.Body)
	}
	switchPasskeys(t, b.ClientWithResponses, false)
	c.Advance(access.RecentAuthentication + time.Minute)
	switchPasskeys(t, b.ClientWithResponses, true)
}

func TestWhoeverSwitchesPasskeysOffKeepsAnotherWayIn(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	b := signedIn(t, in.srv, in.member)
	device := testkit.NewSyncedAuthenticator(smtpBaseURL)
	registerPasskey(t, b, device, "Laptop")
	settings := getSettings(t, in.admin)
	settings.LocalLoginEnabled = false
	// Closing local login ends the sessions it opened, so the passkey opens
	// the next.
	putSettings(t, b.ClientWithResponses, settings)
	b = testkit.NewBrowser(t, in.srv.URL)
	if res := answerPasskeySignIn(t, b, device.Get(t, beginPasskeySignIn(t, b))); res.JSON200 == nil {
		t.Fatalf("signing in = %d %s, want 200", res.StatusCode(), res.Body)
	}
	res := putFeature(t, b.ClientWithResponses, "passkeys", false)
	refusedWith(t, "the last way in", res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "identity_required", "", "")
	wantSignedIn(t, b, "the caller refused")
	if got := featuresOfMe(t, b.ClientWithResponses); !slices.Contains(got, management.ExperimentalFeatureNamePasskeys) {
		t.Errorf("features on after the refusal: %v, want passkeys", got)
	}

	settings.LocalLoginEnabled = true
	putSettings(t, b.ClientWithResponses, settings)
	switchPasskeys(t, b.ClientWithResponses, false)
	if code, _ := meStatus(t, b); code != http.StatusUnauthorized {
		t.Errorf("the caller's own session, opened by a passkey = %d, want 401", code)
	}
}

func TestPasskeysRequiredBeforeAreSwitchedOnOnlyWhereTheyCanBeBoundToAnAddress(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	keeper := in.requirePasskeys(t, management.PasskeyRequirementInstanceAdmins)
	switchPasskeys(t, keeper, false)

	// The same instance, started again without its base URL.
	bare := testkit.StartServer(t, testkit.WithPool(in.pool), testkit.WithClock(testkit.Clock()))
	admin := signedIn(t, bare, in.member).ClientWithResponses
	res := putFeature(t, admin, "passkeys", true)
	refusedWith(t, "with a requirement stored", res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "base_url_required", "", "")
	if res = putFeature(t, admin, "oauth2", true); res.JSON200 == nil {
		t.Errorf("another feature = %d %s, want 200", res.StatusCode(), res.Body)
	}
	settings := getSettings(t, in.admin)
	if *settings.PasskeyRequired != management.PasskeyRequirementInstanceAdmins {
		t.Errorf("the requirement after the refusal = %s, want it kept", *settings.PasskeyRequired)
	}
	switchPasskeys(t, in.session(t), true)
}

func TestPasskeysHeldFromBeforeAreSwitchedOnOnlyWhereTheyCanBeBoundToAnAddress(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	switchPasskeys(t, in.session(t), false)
	bare := testkit.StartServer(t, testkit.WithPool(in.pool), testkit.WithClock(testkit.Clock()))
	switchPasskeys(t, signedIn(t, bare, in.member).ClientWithResponses, true) // nobody holds one

	registerPasskey(t, signedIn(t, in.srv, testkit.NewMember(t, in.pool)), testkit.NewSyncedAuthenticator(smtpBaseURL), "Laptop")
	switchPasskeys(t, in.session(t), false)
	res := putFeature(t, signedIn(t, bare, in.member).ClientWithResponses, "passkeys", true)
	refusedWith(t, "with a passkey held", res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "base_url_required", "", "")
	switchPasskeys(t, in.session(t), true)
}

func TestAPasswordGivenWhilePasskeysWereOffRemovesNoPasskeyOnceTheyAreOn(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	m, device := testkit.NewMember(t, in.pool), testkit.NewSyncedAuthenticator(smtpBaseURL)
	held := registerPasskey(t, signedIn(t, in.srv, m), device, "Laptop")
	switchPasskeys(t, in.session(t), false)
	byPassword, without := signedIn(t, in.srv, m), signedIn(t, in.srv, testkit.NewMember(t, in.pool))
	switchPasskeys(t, in.session(t), true)

	remove := do(byPassword.RemoveMyPasskeyWithResponse(t.Context(), held.Id.String()))
	refusedWith(t, "removing the passkey", remove.StatusCode(), remove.Body, remove.ApplicationproblemJSON403, "reauthentication_required", "", "")
	wantSignedIn(t, byPassword, "the session the password opened")
	proved := reauthenticate(t, byPassword, m.Password)
	refusedWith(t, "the password again", proved.StatusCode(), proved.Body, proved.ApplicationproblemJSON401, "second_factor_required", "", "")
	reauthenticateWithPasskey(t, byPassword, device)
	if remove = do(byPassword.RemoveMyPasskeyWithResponse(t.Context(), held.Id.String())); remove.StatusCode() != http.StatusNoContent {
		t.Errorf("removing it once the passkey proved who is there = %d %s, want 204", remove.StatusCode(), remove.Body)
	}
	// Whoever holds none is asked for nothing new.
	registerPasskey(t, without, testkit.NewSyncedAuthenticator(smtpBaseURL), "Laptop")
}

func TestWhatRequiresAPasskeyIsNotChangedWhilePasskeysAreOff(t *testing.T) {
	in := startSMTPInstance(t, nil)
	admin := in.session(t)
	put := func(change func(*management.AuthSettings)) *management.UpdateAuthSettingsResponse {
		t.Helper()
		settings := getSettings(t, in.admin)
		change(&settings)
		return do(admin.UpdateAuthSettingsWithResponse(t.Context(), settings))
	}
	res := put(func(s *management.AuthSettings) { s.PasskeyRequired = new(management.PasskeyRequirementEveryone) })
	wantPasskeysOff(t, "requiring a passkey", res.StatusCode(), res.Body, res.ApplicationproblemJSON403)
	if res = put(func(s *management.AuthSettings) { s.PasswordMinLength = 14 }); res.JSON200 == nil {
		t.Errorf("another setting, the requirement sent as it is = %d %s, want 200", res.StatusCode(), res.Body)
	}
	if res = put(passkeySignInOff); res.JSON200 == nil || *res.JSON200.PasskeySignInEnabled {
		t.Errorf("passkey sign-in = %d %s, want it changed", res.StatusCode(), res.Body)
	}
	if got := featuresOfMe(t, admin); len(got) != 0 {
		t.Errorf("features on after the settings changed: %v, want none", got)
	}
}

func TestTheMembersWhoUsePasskeysAreCounted(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	admin := signedIn(t, in.srv, in.member)
	holds := func(opts ...testkit.MemberOption) testkit.Member {
		t.Helper()
		m := testkit.NewMember(t, in.pool, opts...)
		b := signedIn(t, in.srv, m)
		registerPasskey(t, b, testkit.NewSyncedAuthenticator(smtpBaseURL), "Laptop")
		return m
	}
	want := func(when string, enabled bool, members, without int) {
		t.Helper()
		expected := management.ExperimentalFeature{
			Feature: management.ExperimentalFeatureNamePasskeys, Enabled: enabled, Members: members, MembersWithoutOtherWayIn: without,
		}
		if got := experimentalFeatures(t, in.admin)[0]; got != expected {
			t.Errorf("%s: %+v, want %+v", when, got, expected)
		}
	}
	holds() // holds a password too
	in.clearPassword(t, holds())
	linked := holds()
	in.clearPassword(t, linked)
	testkit.NewMember(t, in.pool) // holds no passkey
	want("two passwordless", true, 3, 2)

	corp := createProvider(t, admin.ClientWithResponses, corporate(providerSlug()))
	if err := pgidentity.NewStore(in.pool).CreateIdentity(t.Context(), identity.Identity{
		ID: id.New[identity.Identity](id.NewSource(clock.System{})), Provider: id.FromBytes[identity.Provider](corp.Id),
		Subject: "sub-1", Member: id.FromBytes[identity.Member](linked.ID.Bytes()), LinkedAt: testkit.Start,
	}); err != nil {
		t.Fatal(err)
	}
	want("one of them linked an identity", true, 3, 1)

	gone := holds()
	in.clearPassword(t, gone)
	want("another passwordless", true, 4, 2)
	if res := do(admin.DeactivateMemberWithResponse(t.Context(), gone.ID.String())); res.JSON200 == nil {
		t.Fatalf("deactivating = %d %s", res.StatusCode(), res.Body)
	}
	want("who is deactivated", true, 4, 1)
	switchPasskeys(t, admin.ClientWithResponses, false)
	want("switched off", false, 4, 1)
}

func TestSwitchingAnExperimentalFeatureTakesItsValue(t *testing.T) {
	in := startSMTPInstance(t, nil)
	res := do(in.session(t).SwitchExperimentalFeatureWithBodyWithResponse(t.Context(), "passkeys", "application/json", strings.NewReader(`{}`)))
	if res.StatusCode() != http.StatusUnprocessableEntity {
		t.Errorf("a body without enabled = %d %s, want 422", res.StatusCode(), res.Body)
	}
}
