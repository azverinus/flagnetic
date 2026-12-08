package identity

import (
	"context"
	"errors"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/identity"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

var (
	errTestUnreachable    = apperrors.BadGateway("provider_unreachable", "the auth provider could not be reached to test a sign-in")
	errTestSignInNotFound = apperrors.NotFound("not_found", "the auth provider has no such test sign-in of yours, or its result is gone")
)

// TestSignInStore keeps the results of test sign-ins.
type TestSignInStore interface {
	CreateTestSignIn(ctx context.Context, t identity.TestSignIn) error
	// TestSignIn returns the result of a test of provider; ErrNotFound when
	// there is none.
	TestSignIn(ctx context.Context, provider identity.ProviderID, test identity.TestSignInID) (identity.TestSignIn, error)
}

// MemberGroups tells the SCIM groups members are in.
type MemberGroups interface {
	// GroupsOfMembers returns the provider's groups each of members is in,
	// ordered by name; a member in none is absent.
	GroupsOfMembers(ctx context.Context, provider identity.ProviderID, members []identity.MemberID) (map[identity.MemberID][]GroupRef, error)
}

// StartTestSignIn begins a test sign-in.
type StartTestSignIn struct {
	d     SignInDeps
	start *StartSignIn
}

// NewStartTestSignIn returns the handler.
func NewStartTestSignIn(d SignInDeps) *StartTestSignIn {
	return &StartTestSignIn{d: d, start: NewStartSignIn(d)}
}

// StartTestSignInCommand asks to test the provider Slug for Member, the
// instance admin signed in in Session.
type StartTestSignInCommand struct {
	Slug    string
	Member  identity.MemberID
	Session identity.SessionID
}

// Handle creates an attempt bound to the admin, their session and a new cookie,
// and answers the provider's authorization address. The provider may be
// disabled. One whose experimental feature is off is refused
// experimental_feature_disabled, one that lacks part of its connection
// provider_incomplete, any on an instance without a public URL
// base_url_required, and one the instance cannot reach provider_unreachable.
func (h *StartTestSignIn) Handle(ctx context.Context, cmd StartTestSignInCommand) (Started, error) {
	p, err := providerOf(ctx, h.d.Providers, cmd.Slug)
	if err != nil {
		return Started{}, err
	}
	on, err := h.d.Features.FeaturesOn(ctx)
	if err != nil {
		return Started{}, err
	}
	if err = p.FeatureRefusal(on); err != nil {
		return Started{}, err
	}
	if err = p.CheckConnected(); err != nil {
		return Started{}, err
	}
	if h.d.BaseURL == nil {
		return Started{}, ErrBaseURLRequired
	}
	started, err := h.start.startAt(ctx, p, "", &binding{intent: identity.IntentTest, member: cmd.Member, session: cmd.Session})
	var failure *SignInFailure
	if errors.As(err, &failure) {
		return Started{}, errTestUnreachable.WithCause(err)
	}
	return started, err
}

// failTest keeps the failure err ends the test a with as the test's result, and
// sends its browser to the page that shows it; an error with no code of its own
// is sso_failed, as the sign-in page would be told. err is returned as it is for
// an attempt that is no test, and when it is nil.
func (d SignInDeps) failTest(ctx context.Context, a identity.Attempt, err error) error {
	if a.Intent != identity.IntentTest || err == nil {
		return err
	}
	var failure *SignInFailure
	if !errors.As(err, &failure) {
		failure = &SignInFailure{Code: CodeSSOFailed, Intent: a.Intent, Cause: err}
		err = failure
	}
	result := identity.NewFailedTestSignIn(id.New[identity.TestSignIn](d.IDs), a, string(failure.Code), d.now())
	failure.TestPage = a.TestPage(result.ID)
	return errors.Join(err, d.Tests.CreateTestSignIn(ctx, result))
}

// test completes a test: in the session that started it, it judges the person
// as a sign-in would and keeps what it found for the admin to read. It opens no
// session, changes no member, identity, grant or invitation, and records
// nothing in the audit log: the result is all it writes.
func (h *CompleteSignIn) test(ctx context.Context, p identity.Provider, attempt identity.Attempt, cmd CompleteCommand) (SignedIn, error) {
	member, session, ok, err := h.d.Sessions.SessionOf(ctx, cmd.SessionCookie)
	if err != nil {
		return SignedIn{}, fail(CodeSSOFailed, err)
	}
	if !ok || member != attempt.Member || session != attempt.Session {
		return SignedIn{}, fail(CodeAttemptMismatch, errors.New("the session that started the test is not the one completing it"))
	}
	result := identity.NewTestSignIn(id.New[identity.TestSignIn](h.d.IDs), attempt, h.d.now())
	err = h.d.Tx.Within(ctx, func(ctx context.Context) error {
		held, holdErr := h.holdProvider(ctx, p.Slug, attempt.Intent)
		if holdErr != nil {
			return holdErr
		}
		return h.judge(ctx, held, *attempt.Claims, &result)
	})
	// The result is stored once nothing is held any more: it refers to the
	// admin's row, which a change of their access may hold while it waits for
	// the provider.
	if err == nil {
		err = h.d.Tests.CreateTestSignIn(ctx, result)
	}
	if err != nil {
		return SignedIn{}, fail(CodeSSOFailed, err)
	}
	h.d.Logger.InfoContext(ctx, "test sign-in completed",
		"provider", p.Slug, "outcome", string(result.Verdict.Outcome), "code", result.Verdict.Code)
	return SignedIn{Kind: p.Kind, ReturnTo: attempt.TestPage(result.ID), Tested: true}, nil
}

// judge fills in result what a sign-in through p of the person claims describe
// would do.
func (h *CompleteSignIn) judge(ctx context.Context, p identity.Provider, claims identity.VerifiedClaims, result *identity.TestSignIn) error {
	result.Claims = &claims
	result.RequiredGroups, result.MatchedGroups = p.RequiredGroups, p.MatchedGroups(claims)
	who, err := h.resolve(ctx, p, claims)
	if err == nil && who.action == identity.Provision {
		if who.member, err = h.d.Members.PreviewMember(ctx, claims.Email, claims.MemberName()); err != nil {
			// A sign-in fails on an address no member can have.
			err = fail(CodeSSOFailed, err)
		}
		who.found = err == nil
	}
	if who.found {
		result.Verdict.Member = &identity.TestedMember{ID: who.member.ID, Email: who.member.Email, DisplayName: who.member.DisplayName}
	}
	var refused *unresolved
	if errors.As(err, &refused) {
		err = refused.failure()
	}
	var failure *SignInFailure
	if errors.As(err, &failure) {
		result.Verdict.Outcome, result.Verdict.Code = identity.OutcomeRefuse, string(failure.Code)
		if failure.Code == CodeSSORequired {
			result.Verdict.Provider = failure.Provider
		}
		return nil
	}
	if err != nil {
		return err
	}
	result.Verdict.Outcome = who.action.Outcome()
	mappings, err := h.d.Mappings.GroupMappings(ctx, p.ID)
	if err != nil {
		return err
	}
	// What the sign-in would have left the provider knowing: the groups it
	// claimed, in place of those claimed before, beside the member's SCIM
	// groups.
	membership := identity.Membership{Known: true, Groups: append([]string{}, claims.Groups...)}
	pushed, err := h.d.SCIMGroups.GroupsOfMembers(ctx, p.ID, []identity.MemberID{who.member.ID})
	if err != nil {
		return err
	}
	for _, g := range pushed[who.member.ID] {
		membership.Groups = append(membership.Groups, g.DisplayName)
	}
	result.Grants = identity.MappedRoles(mappings, membership)
	result.InstanceAdmin = identity.Entitle(mappings, membership).InstanceAdmin
	return nil
}

// GetTestSignIn answers the result of a test sign-in.
type GetTestSignIn struct {
	providers ProviderStore
	features  Features
	tests     TestSignInStore
	now       func() time.Time
}

// NewGetTestSignIn returns the query.
func NewGetTestSignIn(d SignInDeps) *GetTestSignIn {
	return &GetTestSignIn{providers: d.Providers, features: d.Features, tests: d.Tests, now: d.now}
}

// Handle returns the result of the test of the provider slug member started,
// until it expires; not found for anybody else, so nobody learns whom another
// admin tried. While the provider's experimental feature is off it is refused
// experimental_feature_disabled, as starting the test is: that is also how an
// admin learns why a test the switch overtook judged nobody.
func (h *GetTestSignIn) Handle(ctx context.Context, slug, test string, member identity.MemberID) (identity.TestSignIn, error) {
	p, err := providerOf(ctx, h.providers, slug)
	if err != nil {
		return identity.TestSignIn{}, err
	}
	on, err := h.features.FeaturesOn(ctx)
	if err != nil {
		return identity.TestSignIn{}, err
	}
	if err = p.FeatureRefusal(on); err != nil {
		return identity.TestSignIn{}, err
	}
	testID, err := id.Parse[identity.TestSignIn](test)
	if err != nil {
		return identity.TestSignIn{}, errTestSignInNotFound
	}
	t, err := h.tests.TestSignIn(ctx, p.ID, testID)
	if errors.Is(err, ErrNotFound) || (err == nil && !t.Readable(member, h.now())) {
		return identity.TestSignIn{}, errTestSignInNotFound
	}
	return t, err
}
