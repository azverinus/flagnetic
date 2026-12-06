package management_test

import (
	"crypto/rand"
	"net/http"
	"slices"
	"testing"

	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// recorded returns the names an audit value lists.
func recorded(v any) []string {
	list, _ := v.([]any)
	out := make([]string, 0, len(list))
	for _, item := range list {
		name, _ := item.(string)
		out = append(out, name)
	}
	return out
}

func TestAnAuthProviderNamesTheGroupsItRequires(t *testing.T) {
	srv := testkit.StartServer(t, testkit.WithBaseURL(providerBaseURL))
	admin := testkit.InstanceAdminSession(t, srv)
	bare := management.AuthProviderCreate{Slug: providerSlug(), Kind: new(management.AuthProviderKindOidc), DisplayName: "Corporate SSO"}
	if p := createProvider(t, admin, bare); p.RequiredGroups == nil || len(p.RequiredGroups) != 0 {
		t.Errorf("required_groups of a provider that names none = %#v, want an empty list", p.RequiredGroups)
	}

	body := bare
	clientSecret := "client-secret-" + rand.Text()
	testkit.RecordSecret(clientSecret)
	body.Slug, body.Issuer, body.ClientId, body.ClientSecret = providerSlug(), ptr("https://idp.example.com"), ptr("flagnetic"), &clientSecret
	body.Domains, body.RequiredGroups = &[]string{"example.com"}, &[]string{"Eng", "acme/backend", "Eng"}
	p := createProvider(t, admin, body)
	want := []string{"Eng", "acme/backend"}
	if !slices.Equal(p.RequiredGroups, want) {
		t.Errorf("created with required_groups %q, want %q", p.RequiredGroups, want)
	}
	if _, _, after := providerEntry(t, srv, "auth_provider.created", p); !slices.Equal(recorded(after["required_groups"]), want) {
		t.Errorf("auth_provider.created records required_groups %v", after["required_groups"])
	}

	renamed := patchProvider(t, admin, p.Slug, 1, management.AuthProviderPatch{DisplayName: ptr("Renamed")})
	if renamed.JSON200 == nil || !slices.Equal(renamed.JSON200.RequiredGroups, want) {
		t.Fatalf("an edit of something else = %d: %s", renamed.StatusCode(), renamed.Body)
	}
	blank := patchProvider(t, admin, p.Slug, 2, management.AuthProviderPatch{RequiredGroups: &[]string{"eng", " "}})
	problem := assertProblem(t, "a blank group", blank.StatusCode(), blank.Body, http.StatusUnprocessableEntity, "invalid_auth_provider")
	if problem.Errors == nil || len(*problem.Errors) != 1 || (*problem.Errors)[0].Pointer != "/required_groups/1" {
		t.Errorf("violations = %s, want one at /required_groups/1", raw(problem.Errors))
	}

	emptied := patchProvider(t, admin, p.Slug, 2, management.AuthProviderPatch{RequiredGroups: &[]string{}})
	if emptied.JSON200 == nil || emptied.JSON200.RequiredGroups == nil || len(emptied.JSON200.RequiredGroups) != 0 || emptied.JSON200.Version != 3 {
		t.Fatalf("requiring no group any more = %d: %s", emptied.StatusCode(), emptied.Body)
	}
	got := do(admin.GetAuthProviderWithResponse(t.Context(), p.Slug))
	if got.JSON200 == nil || len(got.JSON200.RequiredGroups) != 0 {
		t.Errorf("read back = %d: %s", got.StatusCode(), got.Body)
	}
}
