package testkit_test

import (
	"testing"
	"time"

	"github.com/azverinus/flagnetic/internal/pkg/pglisten"
	"github.com/azverinus/flagnetic/internal/testkit"
)

// A replica's notification listeners open connections of their own on the
// pool's configuration and ping themselves on them every ping interval. What
// they send is no request's cost: a test counting the statements of a request
// must not see a ping land in its window on a slow machine.
func TestTheQueryLogLeavesOutWhatTheNotificationListenersSend(t *testing.T) {
	pool, queries := testkit.TracedPool(t)
	srv := testkit.StartServer(t, testkit.WithPool(pool),
		testkit.WithListenerOptions(pglisten.Options{PingInterval: 10 * time.Millisecond}))
	srv.AwaitListening(t, "rulesets")
	queries.Reset()
	// Enough for every listener to ping itself many times over.
	time.Sleep(200 * time.Millisecond)
	if n := queries.Containing("pg_notify"); n != 0 {
		t.Errorf("%d statements of the listeners were recorded, want none", n)
	}

	if _, err := pool.Exec(t.Context(), "SELECT pg_notify('pooled', '')"); err != nil {
		t.Fatal(err)
	}
	if n := queries.Containing("'pooled'"); n != 1 {
		t.Errorf("a statement on the pool was recorded %d times, want once", n)
	}
}
