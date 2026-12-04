package management

import (
	"context"

	openapi_types "github.com/oapi-codegen/runtime/types"

	appgovernance "github.com/azverinus/flagnetic/internal/app/governance"
	appworkspace "github.com/azverinus/flagnetic/internal/app/workspace"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/experiments"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/domain/workspace"
)

// ListProjects answers the projects the caller works in: every project for
// an instance admin, else those where they hold a grant. A project token
// never gets here: it reaches its own project only.
func (a *api) ListProjects(ctx context.Context, _ ListProjectsRequestObject) (ListProjectsResponseObject, error) {
	all, only, err := a.h.WorkingProjects.Handle(ctx, callerOf(ctx))
	if err != nil {
		return nil, err
	}
	projects, err := a.h.ListProjects.Handle(ctx, appworkspace.ListProjectsQuery{All: all, Only: only})
	if err != nil {
		return nil, err
	}
	items, err := a.projectsOut(ctx, projects...)
	if err != nil {
		return nil, err
	}
	return ListProjects200JSONResponse{Items: items}, nil
}

// CreateProject creates a project with its defaults.
func (a *api) CreateProject(ctx context.Context, req CreateProjectRequestObject) (CreateProjectResponseObject, error) {
	cmd := appworkspace.CreateProjectCommand{Key: req.Body.Key, Name: req.Body.Name, Request: requestOf(ctx)}
	if req.Body.Description != nil {
		cmd.Description = *req.Body.Description
	}
	p, err := a.h.CreateProject.Handle(ctx, cmd)
	if err != nil {
		return nil, err
	}
	out, err := a.projectsOut(ctx, p)
	if err != nil {
		return nil, err
	}
	return CreateProject201JSONResponse{Body: out[0], Headers: CreateProject201ResponseHeaders{ETag: etag(p.Version)}}, nil
}

// GetProject answers the project the seam found.
func (a *api) GetProject(ctx context.Context, _ GetProjectRequestObject) (GetProjectResponseObject, error) {
	out, err := a.projectsOut(ctx, projectOf(ctx).project)
	if err != nil {
		return nil, err
	}
	return GetProject200JSONResponse{Body: out[0], Headers: GetProject200ResponseHeaders{ETag: etag(out[0].Version)}}, nil
}

// UpdateProject renames the project or changes its description.
func (a *api) UpdateProject(ctx context.Context, req UpdateProjectRequestObject) (UpdateProjectResponseObject, error) {
	expected, err := ifMatch(req.Params.IfMatch)
	if err != nil {
		return nil, err
	}
	p, err := a.h.UpdateProject.Handle(ctx, appworkspace.UpdateProjectCommand{
		Project:  projectOf(ctx).project.ID,
		Change:   workspace.ProjectChange{Key: req.Body.Key, Name: req.Body.Name, Description: req.Body.Description},
		Expected: expected,
		Request:  requestOf(ctx),
	})
	if err != nil {
		return nil, err
	}
	out, err := a.projectsOut(ctx, p)
	if err != nil {
		return nil, err
	}
	return UpdateProject200JSONResponse{Body: out[0], Headers: UpdateProject200ResponseHeaders{ETag: etag(p.Version)}}, nil
}

// DeleteProject deletes the project with everything in it.
func (a *api) DeleteProject(ctx context.Context, req DeleteProjectRequestObject) (DeleteProjectResponseObject, error) {
	expected, err := ifMatch(req.Params.IfMatch)
	if err != nil {
		return nil, err
	}
	err = a.h.DeleteProject.Handle(ctx, appworkspace.DeleteProjectCommand{
		Project: projectOf(ctx).project.ID, Expected: expected, Request: requestOf(ctx),
	})
	if err != nil {
		return nil, err
	}
	return DeleteProject204Response{}, nil
}

// GetProjectMe answers what the caller holds in the project: their grants
// and their effective permissions there.
func (a *api) GetProjectMe(ctx context.Context, _ GetProjectMeRequestObject) (GetProjectMeResponseObject, error) {
	in := projectOf(ctx)
	perms := each(in.permissions, func(p access.Permission) Permission { return string(p) })
	return GetProjectMe200JSONResponse{Grants: each(in.grants, grantOf), Permissions: perms}, nil
}

// ListRoles answers every role with its permissions.
func (a *api) ListRoles(context.Context, ListRolesRequestObject) (ListRolesResponseObject, error) {
	roles := access.Roles()
	out := ListRoles200JSONResponse{Items: make([]Role, len(roles))}
	for i, r := range roles {
		out.Items[i] = Role{Name: RoleName(r.Name), Permissions: each(r.Permissions, func(p access.Permission) Permission { return string(p) })}
	}
	return out, nil
}

// projectsOut answers projects with how many members work in each, how
// many flags and how many environments each has, each counted in one query
// whatever their number.
func (a *api) projectsOut(ctx context.Context, projects ...workspace.Project) ([]Project, error) {
	ids := each(projects, func(p workspace.Project) workspace.ProjectID { return p.ID })
	members, err := a.h.CountProjectMembers.Handle(ctx, ids)
	if err != nil {
		return nil, err
	}
	flagCounts, err := a.h.CountProjectFlags.Handle(ctx, ids)
	if err != nil {
		return nil, err
	}
	environments, err := a.h.CountProjectEnvironments.Handle(ctx, ids)
	if err != nil {
		return nil, err
	}
	return each(projects, func(p workspace.Project) Project {
		return Project{
			Id: openapi_types.UUID(p.ID.Bytes()), Key: p.Key, Name: p.Name, Description: p.Description, MemberCount: members[p.ID],
			FlagCount: flagCounts[p.ID], EnvironmentCount: environments[p.ID], Version: p.Version,
		}
	}), nil
}

// GetProjectSummary answers the project's figures and each environment's,
// each counted by the context holding it. Every list a figure stands for
// needs project.read, which the operation requires, so no figure is left
// out.
func (a *api) GetProjectSummary(ctx context.Context, _ GetProjectSummaryRequestObject) (GetProjectSummaryResponseObject, error) {
	project := projectID(ctx)
	flagFigures, err := a.h.CountFlagFigures.Handle(ctx, project)
	if err != nil {
		return nil, err
	}
	statuses, err := a.h.CountExperiments.Handle(ctx, project)
	if err != nil {
		return nil, err
	}
	awaiting, err := a.h.CountChangeRequests.Handle(ctx, appgovernance.ChangeRequestFilter{
		Project: project, AwaitingDecisionOf: &governance.Taker{As: authorOf(ctx), MayDecide: mayDecide(ctx)},
	})
	if err != nil {
		return nil, err
	}
	environments, err := a.h.CountDeliveryFigures.Handle(ctx, project)
	if err != nil {
		return nil, err
	}
	out := GetProjectSummary200JSONResponse{
		Flags: FlagCounts{
			Total: flagFigures.Total, Temporary: flagFigures.Temporary, Stale: flagFigures.Stale, Archived: flagFigures.Archived,
		},
		Experiments: ExperimentCounts{
			Draft: statuses[experiments.StatusDraft], Running: statuses[experiments.StatusRunning],
			Stopped: statuses[experiments.StatusStopped], Archived: statuses[experiments.StatusArchived],
		},
		Segments: flagFigures.Segments, ChangeRequestsAwaitingMe: awaiting,
		Environments: make([]EnvironmentSummary, len(environments)),
	}
	for i, e := range environments {
		seen := SdksSeen{Server: e.SDKsSeen.Server, Client: e.SDKsSeen.Client}
		out.SdksSeen24h.Server += seen.Server
		out.SdksSeen24h.Client += seen.Client
		out.Environments[i] = EnvironmentSummary{
			Key: e.Key, FlagsOn: flagFigures.On[e.Key], ExperimentsRunning: flagFigures.ExperimentsRunning[e.Key],
			SdksSeen24h: seen, SdkKeys: e.SDKKeys, RulesetVersion: e.Version, LastChangedAt: e.ChangedAt,
		}
	}
	return out, nil
}
