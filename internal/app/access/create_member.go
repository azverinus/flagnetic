package access

import (
	"context"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// CreateMemberStore is what creating a member with a password needs.
type CreateMemberStore interface {
	AuthSettingsSharer
	MemberDirectory
	CreateMember(ctx context.Context, m access.Member, passwordHash string) error
	CreateGrant(ctx context.Context, g access.Grant) error
}

// CreateMember creates a member with a password, who signs in at once
// instead of accepting an invitation.
type CreateMember struct {
	d CreateMemberDeps
}

// CreateMemberDeps are what creating a member with a password works with.
type CreateMemberDeps struct {
	Tx    Transactor
	Store CreateMemberStore
	// Settings tell whether a password is a way in for the email, and give
	// the password policy's minimum length.
	Settings AuthSettingsReader
	Hasher   PasswordHasher
	Audit    AuditLog
	Clock    clock.Clock
	IDs      *id.Source
}

// NewCreateMember returns the handler.
func NewCreateMember(d CreateMemberDeps) *CreateMember { return &CreateMember{d: d} }

// NewMemberGrant is the role in a project a member is created with.
type NewMemberGrant struct {
	// Project is the project, with what the caller holds there.
	Project ProjectRef
	Role    access.RoleName
	// Pointer is where the request holds the role, for a refusal to name.
	Pointer string
}

// check refuses a role that is none of the built-in ones, or that holds a
// permission the caller lacks in the project.
func (g NewMemberGrant) check() error {
	role, ok := access.RoleNamed(g.Role)
	if !ok {
		return access.UnknownRoleError(g.Pointer)
	}
	return access.CheckGrantorCap(g.Project.Held, role)
}

// CreateMemberCommand names the person to create and the password they sign
// in with.
type CreateMemberCommand struct {
	// Caller is the member creating: an instance admin, or one who holds
	// grant.manage in the grant's project.
	Caller      access.Caller
	Email       string
	DisplayName string
	Password    secret.String
	// Grant is the role in a project the member is created with, if any.
	Grant   *NewMemberGrant
	Request governance.Request
}

// Handle creates the active member, who holds the grant at once, recording
// member.created, and grant.created for the grant, both in the grant's
// project. A password that is no way in for the email is refused, sso_required
// naming the provider or local_login_disabled, and one the password policy
// refuses weak_password, before any hash. An email the instance holds is
// refused already_exists, that of an invited member too: their invitation is
// how they join.
func (h *CreateMember) Handle(ctx context.Context, cmd CreateMemberCommand) (MemberView, error) {
	if cmd.Grant != nil {
		if err := cmd.Grant.check(); err != nil {
			return MemberView{}, err
		}
	}
	now := h.d.Clock.Now()
	m, err := access.NewActiveMember(id.New[access.Member](h.d.IDs), cmd.Email, cmd.DisplayName, now)
	if err != nil {
		return MemberView{}, err
	}
	settings, err := h.d.Settings.AuthSettings(ctx)
	if err != nil {
		return MemberView{}, err
	}
	if err = settings.PasswordRefusal(m.Email); err != nil {
		return MemberView{}, err
	}
	if err = access.CheckPassword(cmd.Password.Reveal(), m.Email, settings.PasswordMinLength); err != nil {
		return MemberView{}, err
	}
	hash, err := h.d.Hasher.Hash(ctx, cmd.Password)
	if err != nil {
		return MemberView{}, err
	}
	var view MemberView
	err = h.d.Tx.Within(ctx, func(ctx context.Context) error {
		view, err = h.create(ctx, cmd, m, hash)
		return err
	})
	if err != nil {
		return MemberView{}, err
	}
	return view, nil
}

// create stores m with the password hash and their grant, in the unit of
// work ctx carries.
func (h *CreateMember) create(ctx context.Context, cmd CreateMemberCommand, m access.Member, hash string) (MemberView, error) {
	// The settings are read again where the member is stored, held against a
	// change: one that closed local login or enforced the email's domain
	// while the password was hashed refuses a member who could not sign in.
	settings, err := h.d.Store.ShareAuthSettings(ctx)
	if err != nil {
		return MemberView{}, err
	}
	if err = settings.PasswordRefusal(m.Email); err != nil {
		return MemberView{}, err
	}
	if err = h.d.Store.CreateMember(ctx, m, hash); err != nil {
		return MemberView{}, err
	}
	// Whoever chose the password knows it, so the entry says one was set: it
	// tells who could have signed in as the member.
	records := []governance.Record{{
		Action: "member.created", Entity: memberEntity(m), After: map[string]any{
			"email": m.Email, "display_name": m.DisplayName, "status": m.Status, "instance_admin": m.InstanceAdmin, "password_set": true,
		},
	}}
	if g := cmd.Grant; g != nil {
		grant, grantErr := access.NewGrant(id.New[access.Grant](h.d.IDs), access.NewGrantInput{
			Project: g.Project.ID, Member: m, Role: g.Role, CreatedBy: creatorOf(cmd.Caller), Now: m.CreatedAt,
		})
		if grantErr != nil {
			return MemberView{}, grantErr
		}
		if err = h.d.Store.CreateGrant(ctx, grant); err != nil {
			return MemberView{}, err
		}
		records[0].Project = g.Project.ID
		records = append(records, grantRecord("grant.created", g.Project, grant, m, false))
	}
	if err = recordAll(ctx, h.d.Audit, h.d.IDs, m.CreatedAt, cmd.Request, records...); err != nil {
		return MemberView{}, err
	}
	return viewOf(ctx, h.d.Store, m.ID)
}
