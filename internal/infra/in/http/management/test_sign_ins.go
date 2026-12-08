package management

import (
	"context"

	openapi_types "github.com/oapi-codegen/runtime/types"

	appidentity "github.com/azverinus/flagnetic/internal/app/identity"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/identity"
	"github.com/azverinus/flagnetic/internal/infra/in/http/sso"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// StartTestSignIn starts a test sign-in through an auth provider for the
// caller, whose session the attempt is bound to.
func (a *api) StartTestSignIn(ctx context.Context, req StartTestSignInRequestObject) (StartTestSignInResponseObject, error) {
	c := callerOf(ctx)
	if c.Member == nil || c.Session == nil {
		return nil, access.ErrSessionRequired
	}
	started, err := a.h.StartTestSignIn.Handle(ctx, appidentity.StartTestSignInCommand{
		Slug: req.Provider, Member: identityMemberOf(c.Member.ID), Session: id.FromBytes[identity.Session](c.Session.ID.Bytes()),
	})
	if err != nil {
		return nil, err
	}
	cookie := sso.AttemptCookie(started.Cookie.Reveal(), started.Lifetime, browserOf(ctx).secureCookies)
	return StartTestSignIn200JSONResponse{
		Body:    TestSignInStarted{StartUrl: started.RedirectURL},
		Headers: StartTestSignIn200ResponseHeaders{SetCookie: &cookie},
	}, nil
}

// GetTestSignIn answers the result of a test sign-in the caller started.
func (a *api) GetTestSignIn(ctx context.Context, req GetTestSignInRequestObject) (GetTestSignInResponseObject, error) {
	// A caller who is no member started no test: the zero member finds none.
	var member identity.MemberID
	if c := callerOf(ctx); c.Member != nil {
		member = identityMemberOf(c.Member.ID)
	}
	t, err := a.h.GetTestSignIn.Handle(ctx, req.Provider, req.Test, member)
	if err != nil {
		return nil, err
	}
	return GetTestSignIn200JSONResponse(testSignInOut(t)), nil
}

func testSignInOut(t identity.TestSignIn) TestSignIn {
	out := TestSignIn{
		Id:      openapi_types.UUID(t.ID.Bytes()),
		Verdict: TestSignInVerdict{Outcome: TestSignInOutcome(t.Verdict.Outcome), Code: given(t.Verdict.Code), Provider: given(t.Verdict.Provider)},
		Grants:  make([]TestSignInGrant, 0, len(t.Grants)), InstanceAdmin: t.InstanceAdmin, ExpiresAt: t.ExpiresAt,
	}
	if m := t.Verdict.Member; m != nil {
		out.Verdict.Member = &TestSignInMember{Email: m.Email, DisplayName: m.DisplayName}
		if !m.ID.IsZero() {
			memberID := openapi_types.UUID(m.ID.Bytes())
			out.Verdict.Member.Id = &memberID
		}
	}
	if c := t.Claims; c != nil {
		out.Claims = &TestSignInClaims{Subject: c.Subject, Email: c.Email, EmailVerified: c.EmailVerified, Name: c.Name, Hd: given(c.HostedDomain)}
		if c.HasGroups {
			groups := append([]string{}, c.Groups...)
			out.Claims.Groups = &groups
		}
		out.RequiredGroups = &TestSignInRequiredGroups{
			Required: append([]string{}, t.RequiredGroups...), Matched: append([]string{}, t.MatchedGroups...),
		}
	}
	for _, g := range t.Grants {
		out.Grants = append(out.Grants, TestSignInGrant{
			Project: g.ProjectKey, Role: g.Role, Groups: append([]string{}, g.Groups...), AllMembers: g.AllMembers,
		})
	}
	return out
}
