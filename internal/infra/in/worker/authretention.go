package worker

import (
	"context"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	"github.com/azverinus/flagnetic/internal/infra/metrics"
)

// AuthRetentionName names the auth retention worker in logs, metrics and
// Tick.
const AuthRetentionName = "auth_retention"

// AuthRetention returns the worker purging ended sessions, failed sign-ins
// that no longer count, sources no longer known to their members,
// invitations and password resets long past use, ceremonies and pending
// sign-ins nobody finished in time, and results of test sign-ins past their
// reading, once an hour: nothing
// waits on the purge, which only keeps the tables small. Its metric
// flagnetic_auth_purged_rows_total, registered on reg, counts the rows each
// kind lost.
func AuthRetention(h *appaccess.PurgeAuthRecords, reg prometheus.Registerer) Worker {
	purged := prometheus.NewCounterVec(prometheus.CounterOpts{
		Namespace: metrics.Namespace, Subsystem: "auth", Name: "purged_rows_total",
		Help: "Rows the auth retention worker deleted: ended sessions, email failures, source failures, " +
			"known source failures, known sources, invitations, password resets, ceremonies, pending sign-ins and results of test sign-ins.",
	}, []string{"kind"})
	reg.MustRegister(purged)
	for _, kind := range []string{"sessions", "email_failures", "source_failures", "known_source_failures", "known_sources", "invitations", "password_resets", "ceremonies", "pending_sign_ins", "test_sign_ins"} {
		purged.WithLabelValues(kind)
	}
	return Worker{
		Name: AuthRetentionName, Interval: time.Hour,
		// A backlog left by a long outage is purged a bounded slice per
		// round; the next round goes on where this one stopped.
		Timeout: 5 * time.Minute,
		Round: func(ctx context.Context) error {
			n, err := h.Handle(ctx)
			purged.WithLabelValues("sessions").Add(float64(n.Sessions))
			purged.WithLabelValues("email_failures").Add(float64(n.EmailFailures))
			purged.WithLabelValues("source_failures").Add(float64(n.SourceFailures))
			purged.WithLabelValues("known_source_failures").Add(float64(n.KnownSourceFailures))
			purged.WithLabelValues("known_sources").Add(float64(n.KnownSources))
			purged.WithLabelValues("invitations").Add(float64(n.Invitations))
			purged.WithLabelValues("password_resets").Add(float64(n.PasswordResets))
			purged.WithLabelValues("ceremonies").Add(float64(n.Ceremonies))
			purged.WithLabelValues("pending_sign_ins").Add(float64(n.PendingSignIns))
			purged.WithLabelValues("test_sign_ins").Add(float64(n.TestSignIns))
			return err
		},
	}
}
