package management_test

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// beginJoining returns the creation options b is answered with for the
// invitation link opens.
func beginJoining(t *testing.T, b *testkit.Browser, link string) json.RawMessage {
	t.Helper()
	res := do(b.BeginInvitationPasskeyWithResponse(t.Context(), secretOf(link), management.InvitationPasskeyStart{}))
	if res.JSON200 == nil {
		t.Fatalf("POST /auth/invitations/{secret}/passkey/options = %d: %s", res.StatusCode(), res.Body)
	}
	return *res.JSON200
}

// acceptWithPasskey accepts the invitation link opens with the passkey
// created.
func acceptWithPasskey(t *testing.T, b *testkit.Browser, link string, credential json.RawMessage, name *string) *management.AcceptInvitationWithPasskeyResponse {
	t.Helper()
	return do(b.AcceptInvitationWithPasskeyWithResponse(t.Context(), secretOf(link), management.PasskeyCreate{Credential: credential, Name: name}))
}

// wantStillInvited fails unless link still opens its invitation.
func wantStillInvited(t *testing.T, srv *testkit.Server, link, after string) {
	t.Helper()
	if got := opened(t, srv, link); got.JSON200 == nil {
		t.Errorf("the invitation after %s = %d %s, want it open still", after, got.StatusCode(), got.Body)
	}
}

func TestAnInvitationIsAcceptedByCreatingAPasskey(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	admin := testkit.InstanceAdminSession(t, srv)
	p := createProject(t, admin, projectKey())
	mi, email := inviteTo(t, admin, p.Key, "developer")
	link := *mi.Invitation.Url
	if got := opened(t, srv, link); got.JSON200 == nil || !got.JSON200.PasskeyAllowed {
		t.Fatalf("the invitation = %d %s, want a passkey allowed", got.StatusCode(), got.Body)
	}

	b := testkit.NewBrowser(t, srv.URL)
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)
	res := acceptWithPasskey(t, b, link, device.Create(t, beginJoining(t, b, link)), new("Laptop"))
	if res.JSON200 == nil || res.JSON200.Member == nil || res.JSON200.Member.Email != email || res.JSON200.Member.Status != management.MemberStatusActive {
		t.Fatalf("accepting = %d %s, want the member active and signed in", res.StatusCode(), res.Body)
	}
	if got := currentOf(t, mySessions(t, b)); got.Method != management.SessionMethodPasskey {
		t.Errorf("the session = %+v, want one opened by passkey", got)
	}
	if got := passkeyNames(myPasskeys(t, b)); len(got) != 1 || got[0] != "Laptop" {
		t.Errorf("the passkeys = %v, want Laptop", got)
	}
	if got := grantsOf(t, admin, p.Key, email); len(got) != 1 || got[0].Role != "developer" {
		t.Errorf("grants = %+v, want the developer the invitation carried", got)
	}
	wantGone(t, srv, link, "a used link")
	// The member holds no password, so the passkey is their last way in.
	only := do(b.RemoveMyPasskeyWithResponse(t.Context(), myPasskeys(t, b)[0].Id.String()))
	refusedWith(t, "removing the passkey", only.StatusCode(), only.Body, only.ApplicationproblemJSON409, "last_auth_method", "", "")

	member := mi.Member.Id.String()
	for _, action := range []string{"member.invitation_accepted", "auth.signed_in"} {
		if got := auditOf(t, srv, action, member); len(got) != 1 || got[0].After.(map[string]any)["method"] != "passkey" {
			t.Errorf("%s = %+v, want one by passkey", action, got)
		}
	}
	if got := auditOf(t, srv, "passkey.registered", myPasskeys(t, b)[0].Id.String()); len(got) != 1 || got[0].Actor.MemberId.String() != member {
		t.Errorf("passkey.registered = %+v, want one by the member", got)
	}

	again := testkit.NewBrowser(t, srv.URL)
	if in := answerPasskeySignIn(t, again, device.Get(t, beginPasskeySignIn(t, again))); in.JSON200 == nil || in.JSON200.Member.Email != email {
		t.Errorf("signing in with the passkey = %d %s, want the member", in.StatusCode(), in.Body)
	}
}

func TestTheOptionsOfAnInvitationNameItsEmailMasked(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	mi := invite(t, testkit.InstanceAdminSession(t, srv), "Grace Hopper")
	options := beginJoining(t, testkit.NewBrowser(t, srv.URL), *mi.Invitation.Url)
	var asked struct {
		User struct{ Name, DisplayName string }
	}
	if err := json.Unmarshal(options, &asked); err != nil {
		t.Fatal(err)
	}
	if want := mi.Member.Email[:1] + "***@example.com"; asked.User.Name != want || asked.User.DisplayName != "Grace Hopper" ||
		strings.Contains(string(options), mi.Member.Email) {
		t.Errorf("the options = %s, want them to name %s and never the whole email", options, want)
	}
}

func TestAPasskeyThatProvesNothingLeavesTheInvitationOpen(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), withPasskeys())
	admin := testkit.InstanceAdminSession(t, srv)
	link := *invite(t, admin, "Grace Hopper").Invitation.Url
	other := *invite(t, admin, "Ada Lovelace").Invitation.Url
	b := testkit.NewBrowser(t, srv.URL)
	device := testkit.NewSyncedAuthenticator(passkeyOrigin)

	unverified := testkit.NewSyncedAuthenticator(passkeyOrigin)
	unverified.UserVerified = false
	for name, credential := range map[string]func() json.RawMessage{
		"an unverified user":            func() json.RawMessage { return unverified.Create(t, beginJoining(t, b, link)) },
		"a passkey for someone else":    func() json.RawMessage { return device.Create(t, beginJoining(t, b, other)) },
		"no credential":                 func() json.RawMessage { beginJoining(t, b, link); return json.RawMessage(`{}`) },
		"a ceremony begun in a browser": func() json.RawMessage { return device.Create(t, beginJoining(t, testkit.NewBrowser(t, srv.URL), link)) },
	} {
		res := acceptWithPasskey(t, b, link, credential(), nil)
		refusedWith(t, name, res.StatusCode(), res.Body, res.ApplicationproblemJSON422, "invalid_passkey", "/credential", "invalid_passkey")
		wantStillInvited(t, srv, link, name)
	}

	// A name refused uses nothing up: the same passkey is taken with another.
	created := device.Create(t, beginJoining(t, b, link))
	long := acceptWithPasskey(t, b, link, created, new(strings.Repeat("x", 200)))
	refusedWith(t, "a long name", long.StatusCode(), long.Body, long.ApplicationproblemJSON422, "invalid_passkey", "/name", "too_long")
	if res := acceptWithPasskey(t, b, link, created, nil); res.JSON200 == nil {
		t.Fatalf("the same passkey without the name = %d %s, want 200", res.StatusCode(), res.Body)
	}
	gone := do(b.BeginInvitationPasskeyWithResponse(t.Context(), secretOf(link), management.InvitationPasskeyStart{}))
	refusedWith(t, "options of a used link", gone.StatusCode(), gone.Body, gone.ApplicationproblemJSON410, "invitation_gone", "", "")
	used := acceptWithPasskey(t, b, link, json.RawMessage(`{}`), nil)
	refusedWith(t, "a used link", used.StatusCode(), used.Body, used.ApplicationproblemJSON410, "invitation_gone", "", "")
}

func TestUnknownInvitationLinksAnsweredByPasskeyCountAgainstTheAddress(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(passkeyOrigin), trustLoopback(), withPasskeys())
	b := fromAddress(t, srv, someAddress())
	unknown := "/invitations/" + strings.Repeat("a", 43)
	for range access.SourceFailureLimit {
		res := acceptWithPasskey(t, b, unknown, json.RawMessage(`{}`), nil)
		refusedWith(t, "an unknown link", res.StatusCode(), res.Body, res.ApplicationproblemJSON410, "invitation_gone", "", "")
	}
	res := acceptWithPasskey(t, b, unknown, json.RawMessage(`{}`), nil)
	refusedWith(t, "past the throttle", res.StatusCode(), res.Body, res.ApplicationproblemJSON429, "rate_limited", "", "")
}

func TestAnInvitationTakesAPasskeyOnlyWhereItCouldSignTheMemberIn(t *testing.T) {
	in := startSMTPInstance(t, []testkit.ServerOption{withPasskeys()})
	inviteAs := func(email string) string {
		t.Helper()
		res := do(in.session(t).InviteMemberWithResponse(t.Context(), management.MemberInvite{Email: email, DisplayName: "Grace"}))
		if res.JSON201 == nil {
			t.Fatalf("POST /members = %d: %s", res.StatusCode(), res.Body)
		}
		recordLink(t, res.JSON201)
		return *res.JSON201.Invitation.Url
	}
	corporate, outside := inviteAs("grace@corp.example"), inviteAs("grace@example.com")
	b := testkit.NewBrowser(t, in.srv.URL)
	device := testkit.NewSyncedAuthenticator(smtpBaseURL)
	refused := func(name, link, code string) {
		t.Helper()
		created := device.Create(t, beginJoining(t, b, link))
		switch code {
		case "sso_required":
			in.enforce(t, "corp.example")
		case "passkey_sign_in_disabled":
			in.changeSettings(t, passkeySignInOff)
		}
		if got := opened(t, in.srv, link); got.JSON200 == nil || got.JSON200.PasskeyAllowed {
			t.Errorf("%s: the invitation = %d %s, want no passkey allowed", name, got.StatusCode(), got.Body)
		}
		begin := do(b.BeginInvitationPasskeyWithResponse(t.Context(), secretOf(link), management.InvitationPasskeyStart{}))
		refusedWith(t, name+": options", begin.StatusCode(), begin.Body, begin.ApplicationproblemJSON403, code, "", "")
		res := acceptWithPasskey(t, b, link, created, nil)
		refusedWith(t, name, res.StatusCode(), res.Body, res.ApplicationproblemJSON403, code, "", "")
		wantStillInvited(t, in.srv, link, name)
	}
	refused("an enforced domain", corporate, "sso_required")
	refused("the switch off", outside, "passkey_sign_in_disabled")
	if res := accept(t, b, outside, newPassword); res.JSON200 == nil {
		t.Errorf("accepting with a password while passkeys sign nobody in = %d %s, want 200", res.StatusCode(), res.Body)
	}
}

func TestAMemberWhoJoinsWithAPasskeyIsMailedOfIt(t *testing.T) {
	t.Parallel()
	in := startMailingInstance(t, testkit.MailpitOpen, []testkit.ServerOption{withPasskeys(), testkit.WithDefaultLocale("en")})
	email := newEmail()
	inviteMailed(t, in.session(t), email)
	invitation := in.mp.AwaitMails(t, email, 1)[0]
	start := strings.Index(invitation.Text, "/invitations/")
	if start < 0 {
		t.Fatalf("no link in the mail:\n%s", invitation.Text)
	}
	link := strings.Fields(invitation.Text[start:])[0]
	testkit.RecordSecret(secretOf(link))

	b := testkit.NewBrowser(t, in.srv.URL)
	device := testkit.NewSyncedAuthenticator(smtpBaseURL)
	if res := acceptWithPasskey(t, b, link, device.Create(t, beginJoining(t, b, link)), new("Laptop")); res.JSON200 == nil {
		t.Fatalf("accepting = %d %s, want 200", res.StatusCode(), res.Body)
	}
	for _, got := range in.mp.AwaitMails(t, email, 2) {
		if got.Subject == "A passkey of yours was added to Flagnetic" && strings.Contains(got.Text, "Laptop") {
			return
		}
	}
	t.Error("no mail names the passkey added")
}
