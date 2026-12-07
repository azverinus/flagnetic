package identity

import (
	"slices"
	"strconv"
	"strings"

	"github.com/azverinus/flagnetic/internal/domain/workspace"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
)

// GroupMappingInput is a group mapping as a client states it: a directory
// group, and either a role in the project with the key Project or instance
// admin, never both; or, in place of the group, every member the provider
// knows, who may be given a role in a project only.
type GroupMappingInput struct {
	Group         string
	AllMembers    bool
	Project       string
	Role          string
	InstanceAdmin bool
}

// GroupMapping is a stored group mapping: members of the directory group
// Group, or every member the provider knows, hold Role in Project, or are
// instance admins.
type GroupMapping struct {
	// Group is empty for a mapping of every member.
	Group      string
	AllMembers bool
	// Project and Role are zero for a mapping that makes instance admins.
	Project workspace.ProjectID
	// ProjectKey is the key of Project, for the clients that read mappings.
	ProjectKey    string
	Role          string
	InstanceAdmin bool
}

// CheckGroupMappings returns in as it is when every mapping is well formed,
// and otherwise invalid_group_mappings naming each field to fix: a group that
// is blank, or named beside all members; all members made instance admin; a
// mapping that is neither a role in a project nor instance admin,
// or both, or a project without a role or a role without a project; a role
// knownRole does not accept. That the projects exist is for the caller to
// judge.
func CheckGroupMappings(in []GroupMappingInput, knownRole func(role string) bool) ([]GroupMappingInput, error) {
	var v violations
	for i, m := range in {
		at := "/items/" + strconv.Itoa(i)
		switch {
		case m.AllMembers && m.Group != "":
			v.add(at+"/all_members", "exclusive", "a mapping is for every member or for a group, not both", nil)
		case !m.AllMembers && strings.TrimSpace(m.Group) == "":
			v.add(at+"/group", "blank", "the group must not be blank", nil)
		}
		switch {
		case m.AllMembers && m.InstanceAdmin:
			// Anybody the identity provider lets in would administer the
			// instance, a newcomer at their first sign-in included.
			v.add(at+"/instance_admin", "exclusive", "a mapping of every member grants a role in a project, never instance admin", nil)
		case m.InstanceAdmin && (m.Project != "" || m.Role != ""):
			v.add(at+"/instance_admin", "exclusive", "instance admin stands alone: a mapping grants it or a role in a project, not both", nil)
		case m.InstanceAdmin:
		case m.Project == "" && m.Role == "":
			v.add(at+"/role", "required", "a mapping grants instance admin or a role in a project", nil)
		case m.Project == "":
			v.add(at+"/project", "required", "a role is granted in a project", nil)
		case m.Role == "":
			v.add(at+"/role", "required", "a project is granted a role", nil)
		case !knownRole(m.Role):
			v.add(at+"/role", "unknown_role", "the role is none of owner, maintainer, developer and viewer", nil)
		}
	}
	if len(v) > 0 {
		return nil, apperrors.Invalid("invalid_group_mappings", "the group mappings break a rule; the violations name each field", v...)
	}
	return in, nil
}

// ProjectRole is a role held in a project.
type ProjectRole struct {
	Project workspace.ProjectID
	Role    string
}

// Entitlement is what a person's groups map to at one provider.
type Entitlement struct {
	// Grants are the roles in projects, each once, in the order of the
	// mappings that name them.
	Grants        []ProjectRole
	InstanceAdmin bool
}

// Membership is what an auth provider knows of a member.
type Membership struct {
	// Known is whether the provider knows the member at all: it claimed
	// groups for them, even none, has them in a SCIM group, or they hold an
	// identity at it.
	Known bool
	// Groups are the directory groups they are in.
	Groups []string
}

// Entitle evaluates mappings for a person: the union of what every mapping
// that matches them grants. A mapping of a group matches a person in it,
// exactly, case included, as a directory names it; a mapping of every member
// matches whoever the provider knows.
func Entitle(mappings []GroupMapping, person Membership) Entitlement {
	var out Entitlement
	for _, m := range mappings {
		if !m.matches(person) {
			continue
		}
		if m.InstanceAdmin {
			out.InstanceAdmin = true
			continue
		}
		grant := ProjectRole{Project: m.Project, Role: m.Role}
		if !slices.Contains(out.Grants, grant) {
			out.Grants = append(out.Grants, grant)
		}
	}
	return out
}

func (m GroupMapping) matches(person Membership) bool {
	if m.AllMembers {
		return person.Known
	}
	return slices.Contains(person.Groups, m.Group)
}

// ParseGroupsClaim reads a groups claim as the identity provider sent it: a
// list of strings, empty or not. Anything else (an absent claim, a single
// string, a list holding another type) is not a groups claim, and ok is false.
func ParseGroupsClaim(claim any) (groups []string, ok bool) {
	switch list := claim.(type) {
	case []string:
		return append([]string{}, list...), true
	case []any:
		groups = make([]string, 0, len(list))
		for _, item := range list {
			s, isString := item.(string)
			if !isString {
				return nil, false
			}
			groups = append(groups, s)
		}
		return groups, true
	}
	return nil, false
}
