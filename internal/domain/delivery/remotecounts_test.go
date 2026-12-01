package delivery_test

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/azverinus/flagnetic/eval"
	"github.com/azverinus/flagnetic/internal/domain/delivery"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

func TestTheUserAgentNamesTheSDK(t *testing.T) {
	for ua, want := range map[string]delivery.SDKIdentity{
		"flagnetic-go/1.4.0 (linux)":      {Name: "flagnetic-go", Version: "1.4.0", Platform: "linux"},
		"flagnetic-js/1.2.0 (web)":        {Name: "flagnetic-js", Version: "1.2.0", Platform: "web"},
		"flagnetic-dart/0.1.0":            {Name: "flagnetic-dart", Version: "0.1.0"},
		"Mozilla/5.0 (X11; Linux x86_64)": {Name: "unknown"},
		"":                                {Name: "unknown"},
		"curl/8.4.0":                      {Name: "unknown"},
		"flagnetic-go/" + strings.Repeat("9", 300): {Name: "flagnetic-go", Version: strings.Repeat("9", 256)},
	} {
		if got := delivery.ParseUserAgent(ua); got != want {
			t.Errorf("ParseUserAgent(%q) = %+v, want %+v", ua, got, want)
		}
	}
}

func TestAnSDKIsNamedByItsUserAgentElseByWhatItPosts(t *testing.T) {
	posted := delivery.SDKIdentity{Name: "flagnetic-js", Version: "1.3.0", Platform: "web"}
	for _, c := range []struct {
		ua     string
		posted delivery.SDKIdentity
		want   delivery.SDKIdentity
	}{
		{"flagnetic-swift/2.0.0 (ios)", posted, delivery.SDKIdentity{Name: "flagnetic-swift", Version: "2.0.0", Platform: "ios"}},
		{"Mozilla/5.0 (X11; Linux x86_64)", posted, posted},
		{"", delivery.SDKIdentity{Name: "flagnetic-js"}, delivery.SDKIdentity{Name: "flagnetic-js"}},
		{"Mozilla/5.0", delivery.SDKIdentity{Version: "1.3.0", Platform: "web"}, delivery.SDKIdentity{Name: "unknown"}},
		{"curl/8.4.0", delivery.SDKIdentity{Name: "flagnetic-js\x00", Version: strings.Repeat("9", 300)},
			delivery.SDKIdentity{Name: "flagnetic-js\uFFFD", Version: strings.Repeat("9", 256)}},
	} {
		if got := delivery.IdentifySDK(c.ua, c.posted); got != c.want {
			t.Errorf("IdentifySDK(%q, %+v) = %+v, want %+v", c.ua, c.posted, got, c.want)
		}
	}
}

func TestAContextNamesItsSDKByItsStandardAttributes(t *testing.T) {
	for _, c := range []struct {
		attributes map[string]any
		want       delivery.SDKIdentity
	}{
		{map[string]any{"sdk": "flagnetic-js", "sdk_version": "1.3.0", "platform": "web", "os": "linux"},
			delivery.SDKIdentity{Name: "flagnetic-js", Version: "1.3.0", Platform: "web"}},
		{map[string]any{"sdk": "flagnetic-js", "sdk_version": 1.3, "platform": nil},
			delivery.SDKIdentity{Name: "flagnetic-js"}},
		{map[string]any{"sdk": true, "sdk_version": "1.3.0"}, delivery.SDKIdentity{Version: "1.3.0"}},
		{nil, delivery.SDKIdentity{}},
	} {
		if got := delivery.SDKOfContext(c.attributes); got != c.want {
			t.Errorf("SDKOfContext(%v) = %+v, want %+v", c.attributes, got, c.want)
		}
	}
}

func TestRemoteEvaluationsAreCountedByTheirTrueReason(t *testing.T) {
	key := delivery.SDKKey{Kind: delivery.SDKKeyClient}
	web := delivery.RemoteEvaluator{Key: key, SDK: delivery.SDKIdentity{Name: "flagnetic-js", Version: "1.2.0", Platform: "web"}, AppVersion: "3.1.0"}
	at := time.Date(2026, 9, 19, 10, 0, 0, 0, time.UTC)
	var c delivery.RemoteCounts
	c.Add(web, 5, map[string]eval.Result{
		"checkout": {Variation: "true", Reason: eval.ReasonRule},
		"banner":   {Variation: "on", Reason: eval.ReasonFallthrough},
	}, at.Add(10*time.Second))
	c.Add(web, 7, map[string]eval.Result{"checkout": {Variation: "true", Reason: eval.ReasonRule}}, at)
	other := web
	other.AppVersion = "3.2.0"
	c.Add(other, 7, map[string]eval.Result{"checkout": {Variation: "true", Reason: eval.ReasonRule}}, at)

	flushed := at.Add(time.Minute)
	got := map[string]delivery.SummaryRecord{}
	for _, r := range c.Records(flushed) {
		got[r.Row.Flag+"/"+r.AppVersion] = r
	}
	if len(got) != 3 {
		t.Fatalf("records = %+v, want checkout per app version and banner", got)
	}
	checkout := got["checkout/3.1.0"]
	if checkout.Row.Count != 2 || checkout.Row.Reason != "rule" || checkout.RulesetVersion != 7 || !checkout.PeriodStart.Equal(at) ||
		!checkout.PeriodEnd.Equal(flushed) || !checkout.ReceivedAt.Equal(flushed) || checkout.Source != delivery.SourceRemoteEvaluation ||
		checkout.SDK != web.SDK || !checkout.EventID.IsZero() {
		t.Errorf("checkout = %+v", checkout)
	}
	if b := got["banner/3.1.0"]; b.Row.Count != 1 || b.Row.Reason != "fallthrough" || b.RulesetVersion != 5 {
		t.Errorf("banner = %+v", b)
	}
	if o := got["checkout/3.2.0"]; o.Row.Count != 1 {
		t.Errorf("another app version = %+v", o)
	}
}

var keyCounter byte

func nextKey() byte { keyCounter++; return keyCounter }

func keyN(n byte) delivery.SDKKeyID { return id.FromBytes[delivery.SDKKey]([16]byte{15: n}) }

func manyFlags(n int) map[string]eval.Result {
	results := make(map[string]eval.Result, n)
	for i := range n {
		results[fmt.Sprintf("flag-%d", i)] = eval.Result{Reason: eval.ReasonOff}
	}
	return results
}

func TestOneKeyCannotFillTheGroupsOfAReplica(t *testing.T) {
	var c delivery.RemoteCounts
	noisy := delivery.RemoteEvaluator{Key: delivery.SDKKey{ID: keyN(nextKey())}, SDK: delivery.SDKIdentity{Name: "unknown"}}
	// The key fills its share first and only then asks for three more flags,
	// so which groups it holds does not depend on the order a map iterates in.
	c.Add(noisy, 1, manyFlags(delivery.MaxRemoteCountGroupsPerKey), time.Time{})
	c.Add(noisy, 1, map[string]eval.Result{"extra-1": {}, "extra-2": {}, "extra-3": {}}, time.Time{})
	if c.Len() != delivery.MaxRemoteCountGroupsPerKey || c.Dropped != 3 {
		t.Errorf("groups = %d, dropped = %d, want %d and 3", c.Len(), c.Dropped, delivery.MaxRemoteCountGroupsPerKey)
	}
	// A key already at its share still counts into the groups it holds.
	c.Add(noisy, 1, manyFlags(1), time.Time{})
	if c.Dropped != 3 {
		t.Errorf("an evaluation of a group the key holds was dropped: %d", c.Dropped)
	}
	// The other keys keep counting, up to the groups of the replica.
	for range delivery.MaxRemoteCountGroups / delivery.MaxRemoteCountGroupsPerKey {
		other := delivery.RemoteEvaluator{Key: delivery.SDKKey{ID: keyN(nextKey())}, SDK: delivery.SDKIdentity{Name: "unknown"}}
		c.Add(other, 1, manyFlags(delivery.MaxRemoteCountGroupsPerKey), time.Time{})
	}
	if want := delivery.MaxRemoteCountGroups; c.Len() != want {
		t.Errorf("groups = %d, want the replica's %d", c.Len(), want)
	}
	if c.Dropped != 3+delivery.MaxRemoteCountGroupsPerKey {
		t.Errorf("dropped = %d, want the key's 3 and the full replica's %d", c.Dropped, delivery.MaxRemoteCountGroupsPerKey)
	}
}
