package testkit

import (
	"context"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// QueryLog records the SQL of every statement a pool's own connections send,
// so a test can show how many queries a request costs. A connection opened
// apart from the pool on a copy of its configuration, as a notification
// listener's is, carries the log as its tracer too; what it sends is left
// out, since a listener pings itself on a timer of its own and a ping landing
// between Reset and Containing is no request's cost.
type QueryLog struct {
	mu  sync.Mutex
	sql []string
	// pooled are the connections the pool opened and has not closed.
	pooled map[*pgx.Conn]bool
}

var _ pgx.QueryTracer = (*QueryLog)(nil)

// TraceQueryStart records the statement when one of the pool's connections
// sends it.
func (l *QueryLog) TraceQueryStart(ctx context.Context, conn *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.pooled[conn] {
		l.sql = append(l.sql, data.SQL)
	}
	return ctx
}

// pool marks conn as one of the pool's own, or no longer.
func (l *QueryLog) pool(conn *pgx.Conn, own bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if own {
		l.pooled[conn] = true
	} else {
		delete(l.pooled, conn)
	}
}

// TraceQueryEnd does nothing: a statement counts once it is sent.
func (l *QueryLog) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

// Reset forgets every statement recorded so far.
func (l *QueryLog) Reset() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.sql = nil
}

// Containing returns how many statements recorded since the last Reset hold
// text.
func (l *QueryLog) Containing(text string) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	n := 0
	for _, q := range l.sql {
		if strings.Contains(q, text) {
			n++
		}
	}
	return n
}

// TracedPool returns a pool of its own on the package's migrated schema
// whose connections' statements log records, closed when the test ends.
func TracedPool(t testing.TB) (*pgxpool.Pool, *QueryLog) {
	t.Helper()
	cfg, err := pgxpool.ParseConfig(DatabaseURL(t))
	if err != nil {
		t.Fatal(err)
	}
	log := &QueryLog{pooled: map[*pgx.Conn]bool{}}
	cfg.ConnConfig.Tracer = log
	cfg.AfterConnect = func(_ context.Context, conn *pgx.Conn) error {
		log.pool(conn, true)
		return nil
	}
	cfg.BeforeClose = func(conn *pgx.Conn) { log.pool(conn, false) }
	pool, err := pgxpool.NewWithConfig(t.Context(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool, log
}
