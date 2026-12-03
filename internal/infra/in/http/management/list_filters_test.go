package management_test

import (
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/azverinus/flagnetic/internal/testkit"
)

// Every filter that takes several values takes them as a repeated query
// parameter, up to 50: one more is refused, naming the filter, before
// anything is read.
func TestEveryMultiValueListFilterTakesFiftyValuesAndRefusesMore(t *testing.T) {
	srv := testkit.StartServer(t)
	token := testkit.InstanceAdminToken(t)
	admin := testkit.Client(t, srv, token)
	p := createProject(t, admin, projectKey())
	member := "0190c1e0-0000-7000-8000-000000000001"
	webhook := createWebhook(t, admin, p.Key, siem()).Id.String()
	instanceWebhook := createInstanceWebhook(t, admin, instanceArchive("https://receiver.example/archive")).Id.String()
	project := "/api/v1/projects/" + p.Key
	filters := map[string][][2]string{
		project + "/flags":       {{"type", "boolean"}, {"tag", "payments"}, {"owner", member}, {"state", "on"}},
		project + "/experiments": {{"status", "draft"}, {"flag", "checkout"}, {"owner", member}, {"tag", "web"}},
		project + "/change-requests": {
			{"flag", "checkout"}, {"environment", "staging"}, {"kind", "definition"}, {"state", "open"}, {"author", member},
		},
		project + "/audit": {
			{"actor", member}, {"actor_kind", "member"}, {"action", "flag.created"}, {"entity_kind", "flag"}, {"environment", member},
		},
		project + "/audit/export": {{"actor", member}, {"action", "flag.created"}},
		"/api/v1/audit": {
			{"project", member}, {"actor", member}, {"actor_kind", "member"}, {"action", "flag.created"}, {"entity_kind", "flag"},
			{"environment", member},
		},
		"/api/v1/audit/export":                                {{"project", member}, {"entity_kind", "flag"}},
		project + "/webhooks/" + webhook + "/deliveries":      {{"status", "pending"}, {"event_type", "flag.created"}},
		"/api/v1/webhooks/" + instanceWebhook + "/deliveries": {{"status", "failed"}, {"event_type", "audit.entry"}},
		"/api/v1/members":                                     {{"status", "active"}},
	}
	for path, params := range filters {
		for _, param := range params {
			name, value := param[0], param[1]
			repeated := func(n int) string {
				q := url.Values{}
				if name == "state" {
					q.Set("environment", "staging")
				}
				for range n {
					q.Add(name, value)
				}
				return srv.URL + path + "?" + q.Encode()
			}
			if res := request(t, http.MethodGet, repeated(50), token); res.status != http.StatusOK {
				t.Errorf("%s with 50 %s = %d %s, want it read", path, name, res.status, res.body)
			}
			res := request(t, http.MethodGet, repeated(51), token)
			pr := assertProblem(t, path+" with 51 "+name, res.status, res.body, http.StatusBadRequest, "invalid_request")
			if !strings.HasPrefix(valueOr(pr.Detail), name+" takes at most 50 values") {
				t.Errorf("%s with 51 %s: detail = %q, want it to name the filter", path, name, valueOr(pr.Detail))
			}
		}
	}
}
