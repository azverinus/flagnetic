package management

import (
	"context"
	"errors"

	openapi_types "github.com/oapi-codegen/runtime/types"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	appworkspace "github.com/azverinus/flagnetic/internal/app/workspace"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// ListMembers answers the instance's members.
func (a *api) ListMembers(ctx context.Context, req ListMembersRequestObject) (ListMembersResponseObject, error) {
	var f appaccess.MemberFilter
	statuses, err := filterValues("status", req.Params.Status, MemberStatus.Valid, "invited, active and deactivated")
	if err != nil {
		return nil, err
	}
	for _, s := range statuses {
		f.Statuses = append(f.Statuses, access.MemberStatus(s))
	}
	if req.Params.Q != nil {
		f.Q = *req.Params.Q
	}
	views, err := a.h.ListMembers.Handle(ctx, f)
	if err != nil {
		return nil, err
	}
	items := make([]Member, len(views))
	for i, v := range views {
		items[i] = memberOf(v)
	}
	return ListMembers200JSONResponse(MemberList{Items: items}), nil
}

// GetMember answers one member.
func (a *api) GetMember(ctx context.Context, req GetMemberRequestObject) (GetMemberResponseObject, error) {
	member, err := memberIDOf(req.Member)
	if err != nil {
		return nil, err
	}
	v, err := a.h.GetMember.Handle(ctx, member)
	if err != nil {
		return nil, err
	}
	return GetMember200JSONResponse(memberOf(v)), nil
}

// UpdateMember edits a member.
func (a *api) UpdateMember(ctx context.Context, req UpdateMemberRequestObject) (UpdateMemberResponseObject, error) {
	member, err := memberIDOf(req.Member)
	if err != nil {
		return nil, err
	}
	v, err := a.h.UpdateMember.Handle(ctx, appaccess.UpdateMemberCommand{
		Member: member,
		Change: access.MemberChange{
			Email: req.Body.Email, DisplayName: req.Body.DisplayName, InstanceAdmin: req.Body.InstanceAdmin,
		},
		Request: requestOf(ctx),
	})
	if err != nil {
		return nil, err
	}
	return UpdateMember200JSONResponse(memberOf(v)), nil
}

// DeactivateMember offboards a member.
func (a *api) DeactivateMember(ctx context.Context, req DeactivateMemberRequestObject) (DeactivateMemberResponseObject, error) {
	member, err := memberIDOf(req.Member)
	if err != nil {
		return nil, err
	}
	v, err := a.h.DeactivateMember.Handle(ctx, member, requestOf(ctx))
	if err != nil {
		return nil, err
	}
	return DeactivateMember200JSONResponse(memberOf(v)), nil
}

// ReactivateMember brings a deactivated member back.
func (a *api) ReactivateMember(ctx context.Context, req ReactivateMemberRequestObject) (ReactivateMemberResponseObject, error) {
	member, err := memberIDOf(req.Member)
	if err != nil {
		return nil, err
	}
	res, err := a.h.ReactivateMember.Handle(ctx, member, requestOf(ctx))
	if err != nil {
		return nil, err
	}
	return ReactivateMember200JSONResponse(memberInvitationOf(ctx, res)), nil
}

// InviteMember invites someone and answers their one-time link, or creates
// them with the password the request holds.
func (a *api) InviteMember(ctx context.Context, req InviteMemberRequestObject) (InviteMemberResponseObject, error) {
	cmd := appaccess.InviteMemberCommand{
		Caller: callerOf(ctx), Email: req.Body.Email, DisplayName: req.Body.DisplayName, Request: requestOf(ctx),
	}
	if g := req.Body.Grant; g != nil {
		p, err := a.h.FindProject.Handle(ctx, g.Project)
		if errors.Is(err, appworkspace.ErrNotFound) {
			return nil, access.UnknownProjectError("/grant/project")
		}
		if err != nil {
			return nil, err
		}
		cmd.Grant = &access.InvitationGrant{Project: p.ID, Role: access.RoleName(g.Role)}
	}
	if p := req.Body.Password; p != nil {
		create := appaccess.CreateMemberCommand{
			Caller: cmd.Caller, Email: cmd.Email, DisplayName: cmd.DisplayName, Password: secret.New(*p), Request: cmd.Request,
		}
		if g := cmd.Grant; g != nil {
			// An instance admin holds every permission in every project, so
			// no role is beyond what they may hand out.
			held := access.EffectivePermissions(cmd.Caller, g.Project, nil)
			create.Grant = &appaccess.NewMemberGrant{Project: appaccess.ProjectRef{ID: g.Project, Held: held}, Role: g.Role, Pointer: "/grant/role"}
		}
		m, err := a.h.CreateMember.Handle(ctx, create)
		if err != nil {
			return nil, err
		}
		return InviteMember201JSONResponse{Member: memberOf(m)}, nil
	}
	res, err := a.h.InviteMember.Handle(ctx, cmd)
	if err != nil {
		return nil, err
	}
	return InviteMember201JSONResponse(memberInvitationOf(ctx, res)), nil
}

// ReissueInvitation replaces an invited member's link and answers the new
// one.
func (a *api) ReissueInvitation(ctx context.Context, req ReissueInvitationRequestObject) (ReissueInvitationResponseObject, error) {
	member, err := memberIDOf(req.Member)
	if err != nil {
		return nil, err
	}
	res, err := a.h.ReissueInvitation.Handle(ctx, member, requestOf(ctx))
	if err != nil {
		return nil, err
	}
	return ReissueInvitation201JSONResponse(memberInvitationOf(ctx, res)), nil
}

// passwordResetLinkPath is where the console opens a password reset,
// followed by its secret.
const passwordResetLinkPath = "/password-reset/"

// IssuePasswordReset issues a password reset for a member and answers its
// one-time link, shown this once.
func (a *api) IssuePasswordReset(ctx context.Context, req IssuePasswordResetRequestObject) (IssuePasswordResetResponseObject, error) {
	member, err := memberIDOf(req.Member)
	if err != nil {
		return nil, err
	}
	res, err := a.h.IssueReset.Handle(ctx, appaccess.IssuePasswordResetCommand{
		Caller: callerOf(ctx), Member: member, Request: requestOf(ctx),
	})
	if err != nil {
		return nil, err
	}
	return IssuePasswordReset201JSONResponse{
		Url: browserOf(ctx).console + passwordResetLinkPath + res.Secret.Reveal(), ExpiresAt: res.ExpiresAt,
	}, nil
}

// invitationLinkPath is where the console opens an invitation, followed by
// its secret.
const invitationLinkPath = "/invitations/"

// memberInvitationOf answers res to the request ctx belongs to, with the
// link of the invitation issued, which the console opens at
// /invitations/<secret>, unless the invitation is mailed: its link then
// reaches only the person invited.
func memberInvitationOf(ctx context.Context, res appaccess.InvitedMember) MemberInvitation {
	out := MemberInvitation{Member: memberOf(res.Member)}
	if inv := res.Invitation; inv != nil {
		out.Invitation = &IssuedInvitation{Mailed: inv.Mailed, ExpiresAt: inv.ExpiresAt}
		if !inv.Mailed {
			out.Invitation.Url = new(browserOf(ctx).console + invitationLinkPath + inv.Secret.Reveal())
		}
	}
	return out
}

func memberOf(v appaccess.MemberView) Member {
	out := Member{
		Id: openapi_types.UUID(v.ID.Bytes()), Email: v.Email, DisplayName: v.DisplayName, Status: MemberStatus(v.Status),
		InstanceAdmin: v.InstanceAdmin, CreatedAt: v.CreatedAt, LastSignInAt: v.LastSignInAt, ProjectCount: v.ProjectCount,
	}
	if v.Provisioned() {
		out.Provider = &v.Provider
	}
	return out
}
