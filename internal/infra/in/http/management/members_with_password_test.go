package management_test

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// chosenPassword is the password these tests create members with, recorded
// so no audit entry may hold it.
func chosenPassword() *string {
	const p = "orchard-lantern-quiet-7719"
	testkit.RecordSecret(p)
	return new(p)
}

// wantNobodyCreated fails the test when the instance holds a member with
// email.
func wantNobodyCreated(t *testing.T, admin *management.ClientWithResponses, why, email string) {
	t.Helper()
	if held := listedEmails(t, admin, management.ListMembersParams{Q: &email}); len(held) != 0 {
		t.Errorf("%s: the refusal created %v", why, held)
	}
}

func TestAnInstanceAdminCreatesAMemberWithAPasswordWhoSignsInAtOnce(t *testing.T) {
	srv := testkit.StartServer(t)
	admin := testkit.InstanceAdminSession(t, srv)
	adminID := me(t, srv, testkit.InstanceAdminToken(t)).Member.Id
	email, password := newEmail(), chosenPassword()

	res := do(admin.InviteMemberWithResponse(t.Context(), management.MemberInvite{Email: email, DisplayName: "Grace Hopper", Password: password}))
	if res.JSON201 == nil {
		t.Fatalf("POST /members with a password = %d: %s", res.StatusCode(), res.Body)
	}
	m := res.JSON201.Member
	if m.Email != email || m.DisplayName != "Grace Hopper" || m.Status != management.MemberStatusActive || m.InstanceAdmin || m.ProjectCount != 0 ||
		m.LastSignInAt != nil {
		t.Errorf("created = %+v, want an active member who never signed in", m)
	}
	if res.JSON201.Invitation != nil {
		t.Errorf("the answer holds the invitation %+v, want none", res.JSON201.Invitation)
	}
	if strings.Contains(string(res.Body), *password) {
		t.Errorf("the answer holds the password: %s", res.Body)
	}
	testkit.NewBrowser(t, srv.URL).SignIn(t, email, *password)

	created := auditOf(t, srv, "member.created", m.Id.String())
	if len(created) != 1 || created[0].Actor.MemberId == nil || *created[0].Actor.MemberId != adminID {
		t.Fatalf("member.created = %+v, want one, by the instance admin", created)
	}
	if after, _ := created[0].After.(map[string]any); after["password_set"] != true || after["email"] != email || after["status"] != "active" {
		t.Errorf("member.created after = %v, want an active member created with a password", created[0].After)
	}
	if invited := auditOf(t, srv, "member.invited", m.Id.String()); len(invited) != 0 {
		t.Errorf("member.invited = %+v, want none", invited)
	}
	for _, r := range srv.Logs.Records() {
		line, err := json.Marshal(r)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(line), *password) {
			t.Errorf("a log line holds the password: %s", line)
		}
	}
}

func TestAMemberCreatedWithAPasswordHoldsTheGrantAtOnce(t *testing.T) {
	srv := testkit.StartServer(t)
	admin := testkit.InstanceAdminSession(t, srv)
	adminID := me(t, srv, testkit.InstanceAdminToken(t)).Member.Id
	p := createProject(t, admin, projectKey())
	email := newEmail()

	res := do(admin.InviteMemberWithResponse(t.Context(), management.MemberInvite{
		Email: email, DisplayName: "With Role", Password: chosenPassword(), Grant: &management.InvitationGrantCreate{Project: p.Key, Role: "maintainer"},
	}))
	if res.JSON201 == nil {
		t.Fatalf("POST /members with a password and a grant = %d: %s", res.StatusCode(), res.Body)
	}
	if res.JSON201.Member.ProjectCount != 1 {
		t.Errorf("created = %+v, want them in one project", res.JSON201.Member)
	}
	grants := grantsOf(t, admin, p.Key, email)
	if len(grants) != 1 || grants[0].Role != "maintainer" || grants[0].Source != management.GrantSourceManual ||
		grants[0].CreatedBy == nil || *grants[0].CreatedBy != adminID {
		t.Errorf("grants = %+v, want one maintainer grant by hand, made by the instance admin", grants)
	}

	for name, tc := range map[string]struct {
		grant   management.InvitationGrantCreate
		pointer string
	}{
		"an unknown project": {management.InvitationGrantCreate{Project: "no-such-project", Role: "viewer"}, "/grant/project"},
		"an unknown role":    {management.InvitationGrantCreate{Project: p.Key, Role: "admin"}, "/grant/role"},
	} {
		other := newEmail()
		refused := do(admin.InviteMemberWithResponse(t.Context(), management.MemberInvite{
			Email: other, DisplayName: "Refused", Password: chosenPassword(), Grant: &tc.grant,
		}))
		pr := assertProblem(t, name, refused.StatusCode(), refused.Body, http.StatusUnprocessableEntity, "invalid_grant")
		if pr.Errors == nil || len(*pr.Errors) != 1 || (*pr.Errors)[0].Pointer != tc.pointer {
			t.Errorf("%s: violations = %+v, want one at %s", name, pr.Errors, tc.pointer)
		}
		wantNobodyCreated(t, admin, name, other)
	}
}

func TestAnOwnerCreatesAMemberWithAPasswordInTheirProject(t *testing.T) {
	srv := testkit.StartServer(t)
	admin := testkit.InstanceAdminSession(t, srv)
	p := createProject(t, admin, projectKey())
	owner := memberIn(t, srv, p, access.RoleOwner)
	email, password := newEmail(), chosenPassword()

	res := do(owner.InviteProjectMemberWithResponse(t.Context(), p.Key,
		management.ProjectInvitationCreate{Email: email, DisplayName: "Colleague", Role: "developer", Password: password}))
	if res.JSON201 == nil {
		t.Fatalf("POST /projects/%s/invitations with a password = %d: %s", p.Key, res.StatusCode(), res.Body)
	}
	if m := res.JSON201.Member; m.Status != management.MemberStatusActive || m.InstanceAdmin || m.ProjectCount != 1 || res.JSON201.Invitation != nil {
		t.Errorf("answer = %s, want an active member in one project and no invitation", res.Body)
	}
	testkit.NewBrowser(t, srv.URL).SignIn(t, email, *password)
	if listed := invitedIn(t, owner.ClientWithResponses, p.Key); len(listed) != 0 {
		t.Errorf("the project lists %+v as invited, want nobody", listed)
	}
	if g := grantsOf(t, admin, p.Key, email); len(g) != 1 || g[0].Role != "developer" || g[0].CreatedBy == nil || *g[0].CreatedBy != owner.ID.Bytes() {
		t.Errorf("grants = %+v, want one developer grant made by the owner", g)
	}
	for _, action := range []string{"member.created", "grant.created"} {
		entries := entriesAbout(t, owner.ClientWithResponses, p.Key, action, email)
		if len(entries) != 1 || entries[0].Actor.MemberId == nil || *entries[0].Actor.MemberId != owner.ID.Bytes() {
			t.Errorf("%s in the project's log = %+v, want one, by the owner", action, entries)
		}
	}

	other := newEmail()
	refused := do(owner.InviteProjectMemberWithResponse(t.Context(), p.Key,
		management.ProjectInvitationCreate{Email: other, DisplayName: "Refused", Role: "admin", Password: chosenPassword()}))
	pr := assertProblem(t, "an unknown role", refused.StatusCode(), refused.Body, http.StatusUnprocessableEntity, "invalid_grant")
	if pr.Errors == nil || len(*pr.Errors) != 1 || (*pr.Errors)[0].Pointer != "/role" {
		t.Errorf("violations = %+v, want one at /role", pr.Errors)
	}
	wantNobodyCreated(t, admin, "an unknown role", other)

	maintainer := memberIn(t, srv, p, access.RoleMaintainer)
	forbidden := do(maintainer.InviteProjectMemberWithResponse(t.Context(), p.Key,
		management.ProjectInvitationCreate{Email: other, DisplayName: "Refused", Role: "viewer", Password: chosenPassword()}))
	assertProblem(t, "a maintainer", forbidden.StatusCode(), forbidden.Body, http.StatusForbidden, "forbidden")
	wantNobodyCreated(t, admin, "a maintainer", other)
}

func TestAPasswordCreatesNoMemberTheInstanceHolds(t *testing.T) {
	srv := testkit.StartServer(t)
	admin := testkit.InstanceAdminSession(t, srv)
	p := createProject(t, admin, projectKey())
	owner := memberIn(t, srv, p, access.RoleOwner)

	// The owner invited them to this very project: without a password they
	// would be invited again, with one they are held already.
	mi, email := inviteTo(t, owner.ClientWithResponses, p.Key, "viewer")
	res := do(owner.InviteProjectMemberWithResponse(t.Context(), p.Key,
		management.ProjectInvitationCreate{Email: strings.ToUpper(email), DisplayName: "Again", Role: "owner", Password: chosenPassword()}))
	assertProblem(t, "through the project", res.StatusCode(), res.Body, http.StatusConflict, "already_exists")
	byAdmin := do(admin.InviteMemberWithResponse(t.Context(), management.MemberInvite{Email: email, DisplayName: "Again", Password: chosenPassword()}))
	assertProblem(t, "through the instance", byAdmin.StatusCode(), byAdmin.Body, http.StatusConflict, "already_exists")

	if m := memberOf(t, admin, id.FromBytes[access.Member](mi.Member.Id)); m.Status != management.MemberStatusInvited || m.DisplayName != "Invitee" {
		t.Errorf("the invited member after the refusals = %+v, want them as they were", m)
	}
	acceptedBy(t, srv, *mi.Invitation.Url)
	if g := grantsOf(t, admin, p.Key, email); len(g) != 1 || g[0].Role != "viewer" {
		t.Errorf("grants after accepting = %+v, want the viewer role invited with", g)
	}
}

func TestCreatingAMemberAppliesThePasswordPolicy(t *testing.T) {
	srv := testkit.StartServer(t)
	admin := testkit.InstanceAdminSession(t, srv)
	p := createProject(t, admin, projectKey())
	email := newEmail()
	local, _, _ := strings.Cut(email, "@")

	for rule, password := range map[string]string{
		"an empty password": "", "a short password": "short", "the email's local part": "xx-" + local + "-padding-xx", "a common password": "password1234",
	} {
		byAdmin := do(admin.InviteMemberWithResponse(t.Context(), management.MemberInvite{Email: email, DisplayName: "Weak", Password: &password}))
		inProject := do(admin.InviteProjectMemberWithResponse(t.Context(), p.Key,
			management.ProjectInvitationCreate{Email: email, DisplayName: "Weak", Role: "viewer", Password: &password}))
		for where, pr := range map[string]management.Problem{
			"the instance": assertProblem(t, rule, byAdmin.StatusCode(), byAdmin.Body, http.StatusUnprocessableEntity, "weak_password"),
			"the project":  assertProblem(t, rule, inProject.StatusCode(), inProject.Body, http.StatusUnprocessableEntity, "weak_password"),
		} {
			if pr.Errors == nil || len(*pr.Errors) != 1 || (*pr.Errors)[0].Pointer != "/password" {
				t.Errorf("%s through %s: violations = %+v, want one at /password", rule, where, pr.Errors)
			}
		}
		wantNobodyCreated(t, admin, rule, email)
	}

	malformed := do(admin.InviteMemberWithResponse(t.Context(), management.MemberInvite{Email: "nobody", DisplayName: "Malformed", Password: chosenPassword()}))
	assertProblem(t, "a malformed email", malformed.StatusCode(), malformed.Body, http.StatusUnprocessableEntity, "invalid_member")

	huge := strings.Repeat("x", 8<<10)
	tooLarge := do(admin.InviteMemberWithResponse(t.Context(), management.MemberInvite{Email: email, DisplayName: "Huge", Password: &huge}))
	assertProblem(t, "a 8 KiB password", tooLarge.StatusCode(), tooLarge.Body, http.StatusRequestEntityTooLarge, "request_too_large")
}
