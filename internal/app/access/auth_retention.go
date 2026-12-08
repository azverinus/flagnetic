package access

import (
	"context"
	"errors"
	"time"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/shared/clock"
)

// AuthRetentionStore deletes what signing in leaves behind once it can no
// longer matter.
type AuthRetentionStore interface {
	// TryLockAuthRetention takes, until the transaction ends, the lock that
	// lets one replica purge at a time; false when another holds it.
	TryLockAuthRetention(ctx context.Context) (bool, error)
	// PurgeSessions deletes at most limit sessions the cutoffs end.
	PurgeSessions(ctx context.Context, cut access.SessionCutoffs, limit int) (int, error)
	// PurgeEmailFailures deletes at most limit emails' failures that no lock
	// holds and whose last failure is past the cutoff.
	PurgeEmailFailures(ctx context.Context, cut access.FailureCutoffs, limit int) (int, error)
	// PurgeSourceFailures deletes at most limit sources' failures whose
	// window is over.
	PurgeSourceFailures(ctx context.Context, cut access.FailureCutoffs, limit int) (int, error)
	// PurgeKnownSourceFailures deletes at most limit failures of emails from
	// their members' known sources that no lock holds and whose last
	// failure is past the cutoff.
	PurgeKnownSourceFailures(ctx context.Context, cut access.FailureCutoffs, limit int) (int, error)
	// PurgeKnownSources deletes at most limit sources their members last
	// signed in from at or before the cutoff, which are no longer known.
	PurgeKnownSources(ctx context.Context, cut access.FailureCutoffs, limit int) (int, error)
	// PurgeInvitations deletes at most limit invitations that ended at or
	// before the cutoff, except each member's latest.
	PurgeInvitations(ctx context.Context, cut access.InvitationCutoffs, limit int) (int, error)
	// PurgePasswordResets deletes at most limit password resets that ended
	// at or before the cutoff.
	PurgePasswordResets(ctx context.Context, cut access.PasswordResetCutoffs, limit int) (int, error)
	// PurgeCeremonies deletes at most limit ceremonies that expired at or
	// before expiredBy.
	PurgeCeremonies(ctx context.Context, expiredBy time.Time, limit int) (int, error)
	// PurgePendingSignIns deletes at most limit pending sign-ins that expired
	// at or before expiredBy.
	PurgePendingSignIns(ctx context.Context, expiredBy time.Time, limit int) (int, error)
}

// TestSignInRetention deletes the results of test sign-ins, which the identity
// context keeps.
type TestSignInRetention interface {
	// PurgeTestSignIns deletes at most limit results that expired at or before
	// expiredBy.
	PurgeTestSignIns(ctx context.Context, expiredBy time.Time, limit int) (int, error)
}

// AuthRetentionBatch is how many rows one transaction of the purge deletes,
// so a backlog never holds locks or a transaction open for long.
const AuthRetentionBatch = 1000

// AuthPurged counts the rows one purge deleted.
type AuthPurged struct {
	Sessions            int
	EmailFailures       int
	SourceFailures      int
	KnownSourceFailures int
	KnownSources        int
	Invitations         int
	PasswordResets      int
	Ceremonies          int
	PendingSignIns      int
	TestSignIns         int
}

// PurgeAuthRecords deletes ended sessions, emails' failures that no longer
// count, sources' windows that are over, sources no longer known to their
// members, invitations and password resets long past use, ceremonies and
// pending sign-ins nobody finished in time, and the results of test sign-ins
// past their reading, so their tables do not grow forever.
type PurgeAuthRecords struct {
	tx       Transactor
	store    AuthRetentionStore
	tests    TestSignInRetention
	settings AuthSettingsReader
	clock    clock.Clock
}

// NewPurgeAuthRecords returns the handler, which ends sessions by the
// timeouts settings holds.
func NewPurgeAuthRecords(tx Transactor, store AuthRetentionStore, tests TestSignInRetention, settings AuthSettingsReader, c clock.Clock) *PurgeAuthRecords {
	return &PurgeAuthRecords{tx: tx, store: store, tests: tests, settings: settings, clock: c}
}

// errPurgingElsewhere stops a purge when another replica holds the lock: it
// is doing the same work, and doing it twice would only contend.
var errPurgingElsewhere = errors.New("access: another replica is purging")

// Handle purges in batches, each in a transaction of its own holding the
// purge lock, until a batch finds less than a full batch to delete. When
// another replica holds the lock it leaves the work to it and returns what
// it purged so far.
func (h *PurgeAuthRecords) Handle(ctx context.Context) (AuthPurged, error) {
	settings, err := h.settings.AuthSettings(ctx)
	if err != nil {
		return AuthPurged{}, err
	}
	now := h.clock.Now()
	sessions, failures := access.EndedSessionCutoffs(now, settings.SessionTimeouts()), access.AttemptCutoffs(now)
	invitations, resets := access.InvitationCutoffsAt(now), access.PasswordResetCutoffsAt(now)
	var purged AuthPurged
	for _, step := range []struct {
		count *int
		purge func(ctx context.Context) (int, error)
	}{
		{&purged.Sessions, func(ctx context.Context) (int, error) {
			return h.store.PurgeSessions(ctx, sessions, AuthRetentionBatch)
		}},
		{&purged.EmailFailures, func(ctx context.Context) (int, error) {
			return h.store.PurgeEmailFailures(ctx, failures, AuthRetentionBatch)
		}},
		{&purged.SourceFailures, func(ctx context.Context) (int, error) {
			return h.store.PurgeSourceFailures(ctx, failures, AuthRetentionBatch)
		}},
		{&purged.KnownSourceFailures, func(ctx context.Context) (int, error) {
			return h.store.PurgeKnownSourceFailures(ctx, failures, AuthRetentionBatch)
		}},
		{&purged.KnownSources, func(ctx context.Context) (int, error) {
			return h.store.PurgeKnownSources(ctx, failures, AuthRetentionBatch)
		}},
		{&purged.Invitations, func(ctx context.Context) (int, error) {
			return h.store.PurgeInvitations(ctx, invitations, AuthRetentionBatch)
		}},
		{&purged.PasswordResets, func(ctx context.Context) (int, error) {
			return h.store.PurgePasswordResets(ctx, resets, AuthRetentionBatch)
		}},
		{&purged.Ceremonies, func(ctx context.Context) (int, error) {
			return h.store.PurgeCeremonies(ctx, now, AuthRetentionBatch)
		}},
		{&purged.PendingSignIns, func(ctx context.Context) (int, error) {
			return h.store.PurgePendingSignIns(ctx, now, AuthRetentionBatch)
		}},
		{&purged.TestSignIns, func(ctx context.Context) (int, error) {
			return h.tests.PurgeTestSignIns(ctx, now, AuthRetentionBatch)
		}},
	} {
		err = h.batches(ctx, step.count, step.purge)
		if errors.Is(err, errPurgingElsewhere) {
			return purged, nil
		}
		if err != nil {
			return purged, err
		}
	}
	return purged, nil
}

// batches runs purge, each time under the lock, until it deletes less than
// a full batch, adding what it deletes to count.
func (h *PurgeAuthRecords) batches(ctx context.Context, count *int, purge func(context.Context) (int, error)) error {
	for {
		var n int
		err := h.tx.Within(ctx, func(ctx context.Context) error {
			held, err := h.store.TryLockAuthRetention(ctx)
			if err != nil {
				return err
			}
			if !held {
				return errPurgingElsewhere
			}
			n, err = purge(ctx)
			return err
		})
		if err != nil {
			return err
		}
		*count += n
		if n < AuthRetentionBatch {
			return nil
		}
	}
}
