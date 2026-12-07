package sso_test

import (
	"context"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/infra/in/http/scim"
	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// featured is an instance of its own where one experimental feature is on,
// and the identity provider that answers for the providers of that feature.
type featured struct {
	env
	feature management.ExperimentalFeatureName
	// body describes a provider of the feature that provisions and links the
	// people of example.com.
	body func() management.AuthProviderCreate
	// next makes email the person the identity provider signs in next.
	next func(email string)
	// visit is how a browser is followed to the identity provider and back.
	visit testkit.VisitOptions
}

// providerFeatures starts an instance for each feature an auth provider
// belongs to.
var providerFeatures = map[management.ExperimentalFeatureName]func(*testing.T) featured{
	management.ExperimentalFeatureNameGithub: func(t *testing.T) featured {
		idp, ids := testkit.StartFakeGitHub(t), map[string]testkit.GitHubAccount{}
		return startFeatured(t, "github", preset("github", idp.ClientID, idp.ClientSecret), func(email string) {
			if _, ok := ids[email]; !ok {
				ids[email] = gitHubAccount(email)
			}
			idp.NextGitHubAccount(ids[email])
		}, idp, testkit.WithFakeOAuth2(idp))
	},
	management.ExperimentalFeatureNameGoogle: func(t *testing.T) featured {
		idp := testkit.StartForgingGoogle(t)
		return startFeatured(t, "google", preset("google", idp.ClientID, idp.ClientSecret), func(email string) {
			idp.NextClaims(map[string]any{"sub": "sub-" + email, "email": email, "hd": "example.com"})
		}, nil, testkit.WithForgedGoogle(idp))
	},
	management.ExperimentalFeatureNameYandex: func(t *testing.T) featured {
		idp := testkit.StartFakeYandex(t)
		body := preset("yandex", idp.ClientID, idp.ClientSecret)
		return startFeatured(t, "yandex", func() management.AuthProviderCreate {
			b := body()
			b.RequireVerifiedEmail = new(false)
			return b
		}, func(email string) {
			idp.NextPerson(map[string]any{"id": "id-" + email, "default_email": email, "emails": []string{email}})
		}, idp, testkit.WithFakeOAuth2(idp))
	},
	management.ExperimentalFeatureNameOauth2: func(t *testing.T) featured {
		idp := testkit.StartFakeOAuth2(t)
		return startFeatured(t, "oauth2", func() management.AuthProviderCreate {
			return management.AuthProviderCreate{
				Slug: slug(), Kind: new(management.AuthProviderKindOauth2), DisplayName: "Code forge", Domains: &[]string{"example.com"},
				AuthorizationUrl: &idp.AuthorizationURL, TokenUrl: &idp.TokenURL, UserinfoUrl: &idp.UserInfoURL,
				ClientId: &idp.ClientID, ClientSecret: &idp.ClientSecret, AutoProvision: new(true), LinkByEmail: new(true),
			}
		}, func(email string) {
			idp.NextPerson(map[string]any{"id": "id-" + email, "email": email, "email_verified": true})
		}, nil)
	},
}

func preset(p management.AuthProviderPreset, clientID, clientSecret string) func() management.AuthProviderCreate {
	return func() management.AuthProviderCreate {
		return management.AuthProviderCreate{
			Slug: slug(), Preset: &p, DisplayName: string(p), ClientId: &clientID, ClientSecret: &clientSecret,
			Domains: &[]string{"example.com"}, LinkByEmail: new(true), AutoProvision: new(true),
		}
	}
}

func startFeatured(t *testing.T, f management.ExperimentalFeatureName, body func() management.AuthProviderCreate, next func(string),
	fixed *testkit.FakeOAuth2, opts ...testkit.ServerOption,
) featured {
	t.Helper()
	testkit.RecordSecret(*body().ClientSecret)
	e := startOn(t, testkit.FreshPool(t), append(opts, testkit.WithExperimentalFeatures(access.ExperimentalFeature(f)))...)
	return featured{env: e, feature: f, body: body, next: next, visit: e.at(fixed)}
}

// add creates a provider of the feature and returns its slug.
func (e featured) add(t *testing.T) string {
	t.Helper()
	res, err := e.session(t).CreateAuthProviderWithResponse(t.Context(), e.body())
	if err != nil || res.JSON201 == nil {
		t.Fatalf("creating the provider: %v, %d: %s", err, res.StatusCode(), res.Body)
	}
	if got := res.JSON201.ExperimentalFeature; got == nil || *got != e.feature {
		t.Errorf("the provider belongs to the feature %v, want %s", got, e.feature)
	}
	return res.JSON201.Slug
}

// through signs email in through slug in a new browser.
func (e featured) through(t *testing.T, slug, email string) (*testkit.Browser, testkit.Visit) {
	t.Helper()
	e.next(email)
	b := testkit.NewBrowser(t, e.srv.URL)
	return b, e.signIn(t, b, slug, "", e.visit)
}

func (e env) putFeature(t *testing.T, by *management.ClientWithResponses, f management.ExperimentalFeatureName, enabled bool) *management.SwitchExperimentalFeatureResponse {
	t.Helper()
	res, err := by.SwitchExperimentalFeatureWithResponse(t.Context(), string(f), management.ExperimentalFeatureSwitch{Enabled: enabled})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

// switchFeature switches the feature as the instance admin, failing unless it
// works.
func (e featured) switchFeature(t *testing.T, enabled bool) management.ExperimentalFeature {
	t.Helper()
	res := e.putFeature(t, e.session(t), e.feature, enabled)
	if res.JSON200 == nil || res.JSON200.Enabled != enabled {
		t.Fatalf("switching %s to %t = %d: %s", e.feature, enabled, res.StatusCode(), res.Body)
	}
	return *res.JSON200
}

func (e env) provider(t *testing.T, slug string) management.AuthProvider {
	t.Helper()
	res, err := e.admin.GetAuthProviderWithResponse(t.Context(), slug)
	if err != nil || res.JSON200 == nil {
		t.Fatalf("GET the provider: %v, %d: %s", err, res.StatusCode(), res.Body)
	}
	return *res.JSON200
}

func eachProviderFeature(t *testing.T, f func(t *testing.T, e featured)) {
	t.Helper()
	for name, begin := range providerFeatures {
		t.Run(string(name), func(t *testing.T) { f(t, begin(t)) })
	}
}

func meStatus(t *testing.T, b *testkit.Browser) int {
	t.Helper()
	res, err := b.GetMeWithResponse(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode()
}

func TestAProviderWhoseFeatureIsOffIsTreatedAsADisabledOne(t *testing.T) {
	eachProviderFeature(t, func(t *testing.T, e featured) {
		slug := e.add(t)
		// One member holds nothing else; the other has a password as well.
		only, both := uniqueEmail(), e.passwordMember(t)
		onlyAt, v := e.through(t, slug, only)
		wantSignedInAs(t, onlyAt, v, only)
		bothAt, v := e.through(t, slug, both.Email)
		wantSignedInAs(t, bothAt, v, both.Email)
		invitation, _ := e.inviteTo(t, uniqueEmail(), "", "")
		directory := e.scimClient(t, slug)

		// works checks everything that depends on whether the provider works.
		works := func(t *testing.T, want bool) {
			t.Helper()
			offered := slices.ContainsFunc(authMethods(t, e.env, "").Providers, func(p management.AuthMethodProvider) bool { return p.Slug == slug })
			if offered != want {
				t.Errorf("offered on the sign-in page: %t, want %t", offered, want)
			}
			inv, err := testkit.NewBrowser(t, e.srv.URL).GetInvitationWithResponse(t.Context(), invitation)
			if err != nil || inv.JSON200 == nil {
				t.Fatalf("GET the invitation: %v, %d", err, inv.StatusCode())
			}
			if got := len(inv.JSON200.Providers) == 1; got != want {
				t.Errorf("offered to the invited person: %t, want %t", got, want)
			}
			if got := e.startOnly(t, slug).StatusCode; (got == http.StatusNotFound) == want {
				t.Errorf("starting a sign-in = %d with the provider working: %t", got, want)
			}
			link, err := both.b.LinkMyIdentityWithResponse(t.Context(), slug, management.IdentityLinkStart{})
			if err != nil || (link.JSON200 != nil) != want || (!want && link.StatusCode() != http.StatusNotFound) {
				t.Errorf("starting a link = %v, %d with the provider working: %t", err, link.StatusCode(), want)
			}
			o := e.visit
			o.Stop = func(u *url.URL) bool { return !strings.HasPrefix(u.String(), e.srv.URL) }
			if got := both.b.Visit(t, e.reauthenticateURL(slug, ""), o); (got.Status == http.StatusNotFound) == want {
				t.Errorf("starting a re-authentication = %d with the provider working: %t", got.Status, want)
			}
			if got := identityAt(t, methodsOf(t, both.b), slug).ProviderEnabled; got != want {
				t.Errorf("provider_enabled of the identity = %t, want %t", got, want)
			}
			users, err := directory.ListUsersWithResponse(t.Context(), &scim.ListUsersParams{})
			if wantStatus := map[bool]int{true: http.StatusOK, false: http.StatusUnauthorized}[want]; err != nil || users.StatusCode() != wantStatus {
				t.Errorf("a SCIM token of the provider = %v, %d, want %d", err, users.StatusCode(), wantStatus)
			}
			if p := e.provider(t, slug); !p.Enabled {
				t.Error("the provider's own enabled was changed")
			}
		}
		works(t, true)

		if got := e.switchFeature(t, false); got.Members != 2 || got.MembersWithoutOtherWayIn != 1 {
			t.Errorf("the feature as switched = %+v, want two members, one with no other way in", got)
		}
		for who, b := range map[string]*testkit.Browser{"with no other way in": onlyAt, "with a password": bothAt} {
			if got := meStatus(t, b); got != http.StatusUnauthorized {
				t.Errorf("the session the provider opened for the member %s = %d, want 401", who, got)
			}
		}
		if got := meStatus(t, both.b); got != http.StatusOK {
			t.Errorf("the session a password opened = %d, want 200", got)
		}
		audited, err := e.admin.ListAuditEntriesWithResponse(t.Context(), &management.ListAuditEntriesParams{Action: &management.AuditAction{"experimental_feature.disabled"}})
		if err != nil || audited.JSON200 == nil || len(audited.JSON200.Items) != 1 {
			t.Fatalf("experimental_feature.disabled = %v, %s, want one entry", err, audited.Body)
		}
		if after, _ := audited.JSON200.Items[0].After.(map[string]any); after["sessions_revoked"] != float64(2) {
			t.Errorf("experimental_feature.disabled = %v, want two sessions ended", after)
		}
		works(t, false)
		// The identity is no way in, so the password is the last one.
		removed, err := both.b.RemoveMyPasswordWithResponse(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		wantRefused(t, "removing the password", removed.StatusCode(), removed.Body, removed.ApplicationproblemJSON409, http.StatusConflict, "last_auth_method", "")

		// Nothing was deleted: the same people sign in as the same members.
		e.switchFeature(t, true)
		works(t, true)
		for _, email := range []string{only, both.Email} {
			b, v := e.through(t, slug, email)
			wantSignedInAs(t, b, v, email)
			if n := e.memberCount(t, email); n != 1 {
				t.Errorf("%d members hold %s, want 1", n, email)
			}
		}
	})
}

func TestAProviderWhoseFeatureIsOffIsReadDisabledAndDeletedOnly(t *testing.T) {
	eachProviderFeature(t, func(t *testing.T, e featured) {
		slug := e.add(t)
		e.switchFeature(t, false)
		refused := func(what string, status int, body []byte, p *management.Problem) {
			t.Helper()
			wantRefused(t, what, status, body, p, http.StatusForbidden, "experimental_feature_disabled", "")
			if p != nil && (p.Feature == nil || *p.Feature != string(e.feature)) {
				t.Errorf("%s = %s, want it to name the feature", what, body)
			}
		}
		admin := e.session(t)
		for what, enabled := range map[string]bool{"creating": true, "creating a draft": false} {
			body := e.body()
			body.Enabled = &enabled
			created, err := admin.CreateAuthProviderWithResponse(t.Context(), body)
			if err != nil {
				t.Fatal(err)
			}
			refused(what, created.StatusCode(), created.Body, created.ApplicationproblemJSON403)
		}
		edit := func() *management.UpdateAuthProviderResponse {
			t.Helper()
			res, err := admin.UpdateAuthProviderWithResponse(t.Context(), slug, &management.UpdateAuthProviderParams{IfMatch: new(`"1"`)},
				management.AuthProviderPatch{DisplayName: new("Renamed")})
			if err != nil {
				t.Fatal(err)
			}
			return res
		}
		edited := edit()
		refused("editing", edited.StatusCode(), edited.Body, edited.ApplicationproblemJSON403)
		tested, err := admin.TestAuthProviderWithResponse(t.Context(), slug)
		if err != nil {
			t.Fatal(err)
		}
		refused("testing", tested.StatusCode(), tested.Body, tested.ApplicationproblemJSON403)

		if p := e.provider(t, slug); p.ExperimentalFeature == nil || *p.ExperimentalFeature != e.feature || !p.Enabled {
			t.Errorf("the provider reads %+v, want it enabled, of %s", p, e.feature)
		}
		disabled, err := e.admin.DisableAuthProviderWithResponse(t.Context(), slug)
		if err != nil || disabled.JSON200 == nil || disabled.JSON200.Enabled {
			t.Fatalf("disabling: %v, %d: %s", err, disabled.StatusCode(), disabled.Body)
		}
		enabled, err := admin.EnableAuthProviderWithResponse(t.Context(), slug)
		if err != nil {
			t.Fatal(err)
		}
		refused("enabling", enabled.StatusCode(), enabled.Body, enabled.ApplicationproblemJSON403)

		// Switching the feature on enables no provider disabled meanwhile.
		e.switchFeature(t, true)
		if e.provider(t, slug).Enabled || e.startOnly(t, slug).StatusCode != http.StatusNotFound {
			t.Error("a provider disabled while its feature was off works once it is on")
		}
		e.switchFeature(t, false)
		if res, err := e.admin.DeleteAuthProviderWithResponse(t.Context(), slug); err != nil || res.StatusCode() != http.StatusNoContent {
			t.Errorf("deleting: %v, %d: %s", err, res.StatusCode(), res.Body)
		}
	})
}

// heldAtCompletion signs email in through slug as far as the completion, and
// returns the browser and the address it would open next.
func (e featured) heldAtCompletion(t *testing.T, slug, email string) (*testkit.Browser, string) {
	t.Helper()
	e.next(email)
	b, o := testkit.NewBrowser(t, e.srv.URL), e.visit
	o.Stop = func(u *url.URL) bool { return strings.HasPrefix(u.Path, "/sso/complete/") }
	held := e.signIn(t, b, slug, "", o)
	if !strings.HasPrefix(held.URL.Path, "/sso/complete/") {
		t.Fatalf("the sign-in reached %s before completing", held.URL)
	}
	return b, held.URL.String()
}

func TestASignInUnderWayWhenItsFeatureIsSwitchedOffOpensNoSession(t *testing.T) {
	e := providerFeatures[management.ExperimentalFeatureNameOauth2](t)
	slug := e.add(t)
	email := uniqueEmail()
	if b, v := e.through(t, slug, email); signedIn(t, b) == nil {
		t.Fatalf("the sign-in ended at %s", v.URL)
	}

	t.Run("before it completes", func(t *testing.T) {
		b, next := e.heldAtCompletion(t, slug, email)
		e.switchFeature(t, false)
		wantError(t, b.Visit(t, next, e.visit), b, "sso_failed")
		e.switchFeature(t, true)
	})
	for who, address := range map[string]string{"a member known already": email, "a person not seen before": uniqueEmail()} {
		// The completion read that the feature is on and waits for the settings
		// the switch holds: it judges again by those it then finds.
		t.Run("while it completes, for "+who, func(t *testing.T) {
			b, next := e.heldAtCompletion(t, slug, address)
			before := e.memberCount(t, address)
			var (
				wg   sync.WaitGroup
				done testkit.Visit
			)
			store := pgaccess.NewStore(e.pool)
			err := postgres.NewTransactor(e.pool).Within(t.Context(), func(ctx context.Context) error {
				if _, err := store.LockAuthSettings(ctx); err != nil {
					return err
				}
				wg.Go(func() { done = b.Visit(t, next, e.visit) })
				// The sign-in runs as far as the lock.
				time.Sleep(300 * time.Millisecond)
				return store.SwitchExperimentalFeature(ctx, access.FeatureOAuth2, false)
			})
			wg.Wait()
			if err != nil {
				t.Fatal(err)
			}
			wantError(t, done, b, "sso_failed")
			if got := e.memberCount(t, address); got != before {
				t.Errorf("%d members hold the address, want %d as before", got, before)
			}
			e.switchFeature(t, true)
		})
	}
}

func TestAFeatureAnEnforcedDomainNeedsIsNotSwitchedOff(t *testing.T) {
	eachProviderFeature(t, func(t *testing.T, e featured) {
		slug := e.add(t)
		email := uniqueEmail()
		b, v := e.through(t, slug, email)
		wantSignedInAs(t, b, v, email)
		// Their own domain stays theirs to sign in with a password.
		keeper := testkit.NewMember(t, e.pool, testkit.AsInstanceAdmin(), testkit.WithEmail("keeper@elsewhere.example"))
		admin := testkit.NewBrowser(t, e.srv.URL)
		admin.SignIn(t, keeper.Email, keeper.Password)
		enforce(t, admin.ClientWithResponses, "example.com", slug)

		res := e.putFeature(t, admin.ClientWithResponses, e.feature, false)
		wantInUse(t, "switching off", res.StatusCode(), res.Body, res.ApplicationproblemJSON409, "enforced domains")
		if got := meStatus(t, b); got != http.StatusOK {
			t.Errorf("a session of the provider after the refusal = %d, want 200", got)
		}

		if res := putSettings(t, admin.ClientWithResponses, func(s *management.AuthSettings) { s.SsoEnforcedDomains = []management.SsoEnforcedDomain{} }); res.JSON200 == nil {
			t.Fatalf("lifting the enforcement = %d: %s", res.StatusCode(), res.Body)
		}
		e.switchFeature(t, false)
		enforced := putSettings(t, admin.ClientWithResponses, func(s *management.AuthSettings) {
			s.SsoEnforcedDomains = []management.SsoEnforcedDomain{{Domain: "example.com", Provider: slug}}
		})
		if p := enforced.ApplicationproblemJSON422; p == nil || !strings.Contains(string(enforced.Body), "provider_disabled") {
			t.Errorf("enforcing a domain to it while its feature is off = %d %s, want 422 provider_disabled", enforced.StatusCode(), enforced.Body)
		}
	})
}

func TestTheFeatureOfTheOnlyWayInIsNotSwitchedOff(t *testing.T) {
	e := providerFeatures[management.ExperimentalFeatureNameOauth2](t)
	idp := testkit.StartForgingIDP(t)
	first, second := e.add(t), e.add(t)
	other := e.forged(t, idp, nil)
	admin := testkit.NewMember(t, e.pool, testkit.AsInstanceAdmin())
	viaFirst, v := e.through(t, first, admin.Email)
	wantSignedInAs(t, viaFirst, v, admin.Email)
	if res := putSettings(t, viaFirst.ClientWithResponses, func(s *management.AuthSettings) { s.LocalLoginEnabled = false }); res.JSON200 == nil {
		t.Fatalf("disabling local login = %d: %s", res.StatusCode(), res.Body)
	}

	// The instance keeps another provider, the caller no other identity.
	res := e.putFeature(t, viaFirst.ClientWithResponses, e.feature, false)
	wantRefused(t, "leaving the caller no way in", res.StatusCode(), res.Body, res.ApplicationproblemJSON422, http.StatusUnprocessableEntity, "identity_required", "")
	wantSettings(t, e.link(t, idp, viaFirst, other, "sub-admin", nil), "")

	// Either provider may be disabled while the other works, but the switch
	// takes both at once.
	if res, err := e.admin.DisableAuthProviderWithResponse(t.Context(), other); err != nil || res.JSON200 == nil {
		t.Fatalf("disabling the other provider: %v, %d: %s", err, res.StatusCode(), res.Body)
	}
	res = e.putFeature(t, viaFirst.ClientWithResponses, e.feature, false)
	wantInUse(t, "switching off with no other provider enabled", res.StatusCode(), res.Body, res.ApplicationproblemJSON409, "only way in")
	if res, err := e.admin.DisableAuthProviderWithResponse(t.Context(), second); err != nil || res.JSON200 == nil {
		t.Errorf("disabling one of the two: %v, %d: %s", err, res.StatusCode(), res.Body)
	}

	if res, err := viaFirst.EnableAuthProviderWithResponse(t.Context(), other); err != nil || res.JSON200 == nil {
		t.Fatalf("enabling the other provider: %v, %d: %s", err, res.StatusCode(), res.Body)
	}
	if res = e.putFeature(t, viaFirst.ClientWithResponses, e.feature, false); res.JSON200 == nil {
		t.Fatalf("switching off with another way in = %d: %s", res.StatusCode(), res.Body)
	}
	if got := meStatus(t, viaFirst); got != http.StatusUnauthorized {
		t.Errorf("the caller's own session, opened through the feature = %d, want 401", got)
	}
	// With the feature off, its enabled provider is no way in for the rest.
	disabled, err := e.admin.DisableAuthProviderWithResponse(t.Context(), other)
	if err != nil {
		t.Fatal(err)
	}
	wantInUse(t, "disabling the only provider that works", disabled.StatusCode(), disabled.Body, disabled.ApplicationproblemJSON409, "only way in")
}

func TestAProviderWhoseMappingsGrantedIsStillDeletedWhileItsFeatureIsOff(t *testing.T) {
	idp := testkit.StartFakeOAuth2(t)
	e := startOn(t, testkit.FreshPool(t), testkit.WithProviderFeatures())
	slug := e.createOAuth2(t, idp, nil)
	project := e.project(t)
	e.mapGroups(t, slug, projectMapping("eng", project, "developer"))
	if res := e.putFeature(t, e.session(t), management.ExperimentalFeatureNameOauth2, false); res.JSON200 == nil {
		t.Fatalf("switching off = %d: %s", res.StatusCode(), res.Body)
	}
	e.mapGroups(t, slug)
	if res, err := e.admin.DeleteAuthProviderWithResponse(t.Context(), slug); err != nil || res.StatusCode() != http.StatusNoContent {
		t.Errorf("deleting: %v, %d: %s", err, res.StatusCode(), res.Body)
	}
}

func TestOIDCAndSAMLProvidersWithoutAPresetBelongToNoFeature(t *testing.T) {
	google, saml := testkit.StartForgingGoogle(t), testkit.StartForgingSAMLIDP(t)
	plain := testkit.StartForgingIDP(t)
	e := startOn(t, testkit.FreshPool(t), testkit.WithForgedGoogle(google), testkit.WithProviderFeatures())
	providers := map[string]management.AuthProvider{
		"an OIDC provider":                        e.provider(t, e.forged(t, plain, nil)),
		"an OIDC provider whose issuer is Google": e.provider(t, e.forged(t, google, nil)),
		"a SAML provider":                         e.createSAML(t, saml, nil),
	}
	// signIn signs a person not seen before in through the provider name.
	signIn := func(t *testing.T, name string) *testkit.Browser {
		t.Helper()
		p, email := providers[name], uniqueEmail()
		if p.Kind == management.AuthProviderKindSaml {
			b, v := e.samlSignIn(t, saml, p.Slug, "", samlPerson(email))
			wantSignedInAs(t, b, v, email)
			return b
		}
		idp := plain
		if *p.Issuer == google.Issuer {
			idp = google
		}
		_, b := e.provisionedMember(t, idp, p.Slug, "sub-"+email)
		return b
	}
	open := map[string]*testkit.Browser{}
	for name, p := range providers {
		if p.ExperimentalFeature != nil {
			t.Errorf("%s belongs to %s", name, *p.ExperimentalFeature)
		}
		open[name] = signIn(t, name)
	}
	for f := range providerFeatures {
		if res := e.putFeature(t, e.session(t), f, false); res.JSON200 == nil {
			t.Fatalf("switching %s off = %d: %s", f, res.StatusCode(), res.Body)
		}
	}
	for name := range providers {
		t.Run(name, func(t *testing.T) {
			if got := meStatus(t, open[name]); got != http.StatusOK {
				t.Errorf("the session it opened = %d once every feature is off, want 200", got)
			}
			signIn(t, name)
		})
	}
}
