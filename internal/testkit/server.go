package testkit

import (
	"bufio"
	"cmp"
	"context"
	"crypto/x509"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	appaccess "github.com/azverinus/flagnetic/internal/app/access"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/governance"
	"github.com/azverinus/flagnetic/internal/infra/compose"
	"github.com/azverinus/flagnetic/internal/infra/config"
	flaghttp "github.com/azverinus/flagnetic/internal/infra/in/http"
	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	"github.com/azverinus/flagnetic/internal/infra/in/worker"
	"github.com/azverinus/flagnetic/internal/infra/metrics"
	"github.com/azverinus/flagnetic/internal/infra/out/postgres"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	pgdelivery "github.com/azverinus/flagnetic/internal/infra/out/postgres/delivery"
	pgevents "github.com/azverinus/flagnetic/internal/infra/out/postgres/events"
	pgsinks "github.com/azverinus/flagnetic/internal/infra/out/postgres/sinks"
	"github.com/azverinus/flagnetic/internal/pkg/pglisten"
	"github.com/azverinus/flagnetic/internal/shared/clock"
	"github.com/azverinus/flagnetic/internal/shared/secret"
)

// Server is a replica's public handler served in-process, for black-box HTTP
// tests without a network listener of the binary's own.
type Server struct {
	// URL is the base URL, such as http://127.0.0.1:53211.
	URL string
	// Logs captures everything the server logs.
	Logs *LogSink

	edge           *flaghttp.Server
	metrics        http.Handler
	runner         *worker.Runner
	listeners      *postgres.Listeners
	background     func()
	waitBackground func(ctx context.Context)
	pool           *pgxpool.Pool
	hold           *pgevents.IngestHold
	sinkFault      *pgsinks.Fault
}

// LoseNextSinkCommit makes the next batch a sink's target acknowledges go
// unrecorded, as a replica dying between the acknowledgement and the commit of
// the stream's cursor would: the stream sends the same batch again, under the
// same delivery ID, once its lease has run out.
func (s *Server) LoseNextSinkCommit() { s.sinkFault.LoseNextCommit() }

// HoldNextSinkGapRecording stops the next gap a sink records inside the
// retention's transaction until release is called; reached is closed once it
// is stopped there.
func (s *Server) HoldNextSinkGapRecording() (reached <-chan struct{}, release func()) {
	return s.sinkFault.HoldNextGapRecording()
}

// HoldNextSinkSearch holds the next search for where a replay or an enable of
// a sink starts, before it reads the raw tables: reached is closed once the
// search is under way and release lets it read.
func (s *Server) HoldNextSinkSearch() (reached <-chan struct{}, release func()) {
	return s.sinkFault.HoldNextSearch()
}

// CloseBackground ends the work the replica's use cases started on their
// own, such as ruleset loads nobody waits for, as stopping the replica
// does.
func (s *Server) CloseBackground() { s.background() }

// WaitBackground returns once the work the replica's requests started after
// their answers has ended, such as the record of a failed sign-in.
func (s *Server) WaitBackground(t testing.TB) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	s.waitBackground(ctx)
}

// Drain begins the replica's drain, as the stop signal does.
func (s *Server) Drain() { s.edge.Drain() }

// Listen starts a notification listener of the server's replica, reported on
// its registry, until the test ends.
func (s *Server) Listen(channel string, h pglisten.Handler, opts pglisten.Options) {
	s.listeners.Start(channel, h, opts)
}

// Metric returns the value of one sample of a scrape, named as it is written,
// such as `flagnetic_listener_up{channel="rulesets"}`, or -1 when the scrape
// has none.
func Metric(t testing.TB, scrape, series string) float64 {
	t.Helper()
	sc := bufio.NewScanner(strings.NewReader(scrape))
	for sc.Scan() {
		if v, ok := strings.CutPrefix(sc.Text(), series+" "); ok {
			f, err := strconv.ParseFloat(v, 64)
			if err != nil {
				t.Fatalf("%s: %v", series, err)
			}
			return f
		}
	}
	return -1
}

// AwaitListening returns once the replica listens on channel, failing after
// 5 seconds. A replica starts listening shortly after it starts serving; a
// test that must not see what a replica does while it is not listening yet
// waits for it.
func (s *Server) AwaitListening(t testing.TB, channel string) {
	t.Helper()
	series := `flagnetic_listener_up{channel="` + channel + `"}`
	for deadline := time.Now().Add(5 * time.Second); Metric(t, s.Scrape(t), series) != 1; {
		if time.Now().After(deadline) {
			t.Fatalf("the replica is not listening on %s after 5 seconds", channel)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// Tick runs one round of the worker called name, through the runner's
// wrapper. The in-process server never starts the workers' timers: a test
// drives every round it wants, when it wants.
func (s *Server) Tick(t testing.TB, name string) error {
	t.Helper()
	return s.runner.Tick(t.Context(), name)
}

// TickWith is Tick under ctx, which a test cancels to end a round as a
// shutdown would.
func (s *Server) TickWith(ctx context.Context, name string) error {
	return s.runner.Tick(ctx, name)
}

// Scrape returns the server's metrics in the Prometheus text format, as the
// metrics listener serves them.
func (s *Server) Scrape(t testing.TB) string {
	t.Helper()
	rec := httptest.NewRecorder()
	s.metrics.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/metrics", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("scrape = %d: %s", rec.Code, rec.Body)
	}
	return rec.Body.String()
}

type serverOptions struct {
	web     management.Options
	clock   clock.Clock
	workers []worker.Worker
	pool    *pgxpool.Pool
	edge    []func(*flaghttp.Options)
	routes  []route
	// console is the default locale of the console served, "" for none.
	console  string
	listen   pglisten.Options
	targets  governance.TargetPolicy
	resolver compose.TargetResolver
	// idp carries the requests to OpenID Connect and OAuth2 providers, the
	// default transport when nil.
	idp         http.RoundTripper
	hashCounter *HashCounter
	fault       *pgdelivery.RulesetLoadFault
	limits      []func(*config.RateLimits)
	// aliasLinksLimit and firstExposuresLimit are the limits of what an
	// environment keeps of each; 0 keeps the configuration's.
	aliasLinksLimit, firstExposuresLimit int
	// auditExportMax is the most entries a download of the audit log holds,
	// 0 for the configuration's default.
	auditExportMax int
	// auditExportConcurrent is how many downloads of the audit log run at
	// once; 0 keeps the configuration's.
	auditExportConcurrent int
	// digest is when the weekly stale-flag digest is due, the
	// configuration's default when nil.
	digest *governance.DigestSlot
	// mailRoots are the roots SMTP servers' certificates are verified
	// against, the system's when nil.
	mailRoots *x509.CertPool
	// defaultLocale is the language of a mail whose recipient chose none,
	// the configuration's default when "".
	defaultLocale string
	// features are the experimental features switched on.
	features []access.ExperimentalFeature
}

type route struct {
	pattern string
	build   func(*flaghttp.Server) http.Handler
	opts    []flaghttp.RouteOption
}

// WithRoute mounts the handler build returns on pattern, for a test to
// exercise the edge through routes of its own. build receives the server, to
// answer errors through it or log with its logger.
func WithRoute(pattern string, build func(*flaghttp.Server) http.Handler, opts ...flaghttp.RouteOption) ServerOption {
	return func(o *serverOptions) { o.routes = append(o.routes, route{pattern, build, opts}) }
}

// WithWorker registers w with the server's runner, for Tick.
func WithWorker(w worker.Worker) ServerOption {
	return func(o *serverOptions) { o.workers = append(o.workers, w) }
}

// WithEdge changes the edge's options, which otherwise are the defaults of
// the configuration.
func WithEdge(change func(*flaghttp.Options)) ServerOption {
	return func(o *serverOptions) { o.edge = append(o.edge, change) }
}

// ServerOption changes what the in-process server is built with.
type ServerOption func(*serverOptions)

// WithListenerOptions starts the replica's notification listeners with o,
// such as a short ping interval and the fault hook that silences them.
func WithListenerOptions(o pglisten.Options) ServerOption {
	return func(so *serverOptions) { so.listen = o }
}

// SilenceableListener returns listener options whose fault lets a test
// silence the listener and have it found deaf within about a second. Pings
// go out every 50ms so the silence is noticed soon after it starts, but each
// may take a full second to come back: under the race detector on a busy CI
// runner a round trip to PostgreSQL can exceed a tighter timeout, and a
// listener found deaf by a slow pong before the test silenced it waits out
// its backoff instead of being up when the test expects it to be. Once
// found deaf while silenced, the listener stays down until the fault is
// restored, so the default backoff serves.
func SilenceableListener(f *pglisten.Fault) pglisten.Options {
	return pglisten.Options{PingInterval: 50 * time.Millisecond, PingTimeout: time.Second, Fault: f}
}

// WithRulesetLoadFault lets f stall the replica's ruleset materializations.
func WithRulesetLoadFault(f *pgdelivery.RulesetLoadFault) ServerOption {
	return func(o *serverOptions) { o.fault = f }
}

// WithRateLimits changes the SDK API's limits, which otherwise are the
// defaults of the configuration.
func WithRateLimits(change func(*config.RateLimits)) ServerOption {
	return func(o *serverOptions) { o.limits = append(o.limits, change) }
}

// WithEventLimits serves with the most alias links an environment keeps and
// the most first exposures an experiment keeps in one, instead of the
// configuration's.
func WithEventLimits(aliasLinks, firstExposures int) ServerOption {
	return func(o *serverOptions) { o.aliasLinksLimit, o.firstExposuresLimit = aliasLinks, firstExposures }
}

// WithAuditExportMaxEntries serves with n as the most entries one download of
// the audit log may hold, instead of the configuration's default.
func WithAuditExportMaxEntries(n int) ServerOption {
	return func(o *serverOptions) { o.auditExportMax = n }
}

// WithAuditExportMaxConcurrent serves with n as the most downloads of the
// audit log running at once, instead of the configuration's default.
func WithAuditExportMaxConcurrent(n int) ServerOption {
	return func(o *serverOptions) { o.auditExportConcurrent = n }
}

// WithDigestSlot serves with the weekly stale-flag digest due at slot instead
// of the configuration's default.
func WithDigestSlot(slot governance.DigestSlot) ServerOption {
	return func(o *serverOptions) { o.digest = &slot }
}

// WithMailRoots serves verifying SMTP servers' certificates against roots,
// such as MailpitRoots, instead of the system's.
func WithMailRoots(roots *x509.CertPool) ServerOption {
	return func(o *serverOptions) { o.mailRoots = roots }
}

// WithDefaultLocale serves as FLAGNETIC_DEFAULT_LOCALE does.
func WithDefaultLocale(locale string) ServerOption {
	return func(o *serverOptions) { o.defaultLocale = locale }
}

// WithWebhookTargets serves allowing webhook targets as p does, such as a
// receiver the test runs on loopback over plain http.
func WithWebhookTargets(p governance.TargetPolicy) ServerOption {
	return func(o *serverOptions) { o.targets = p }
}

// WithResolver serves resolving the names of webhook and sink targets with r
// instead of the default, which answers the names reserved for documentation
// and tests (.example, .invalid and .test) as not found at once and
// leaves any other to the system's resolver. A test of how a target's name
// resolves passes one answering the addresses it wants.
func WithResolver(r compose.TargetResolver) ServerOption {
	return func(o *serverOptions) { o.resolver = r }
}

// WithForgedGoogle serves with idp, started by StartForgingGoogle, answering
// for Google: a provider of the Google preset signs in through it.
func WithForgedGoogle(idp *ForgingIDP) ServerOption {
	return func(o *serverOptions) { o.idp = forgedGoogle{idp} }
}

// WithFakeOAuth2 serves with idp, started by StartFakeGitHub or
// StartFakeYandex, answering for that provider: one of its preset signs in
// through it.
func WithFakeOAuth2(idp *FakeOAuth2) ServerOption {
	return func(o *serverOptions) { o.idp = answeredByFake{idp} }
}

// HashCounter counts the password hashes and verifications of a server.
type HashCounter struct {
	hashes, verifications atomic.Int64
}

// Hashes is how many passwords were hashed.
func (c *HashCounter) Hashes() int { return int(c.hashes.Load()) }

// Verifications is how many passwords were verified, against a stored hash
// or the placeholder an unknown email is verified against.
func (c *HashCounter) Verifications() int { return int(c.verifications.Load()) }

type countingVerifier struct {
	appaccess.PasswordVerifier
	counter *HashCounter
}

func (v countingVerifier) Hash(ctx context.Context, p secret.String) (string, error) {
	v.counter.hashes.Add(1)
	return v.PasswordVerifier.Hash(ctx, p)
}

func (v countingVerifier) Verify(ctx context.Context, p secret.String, encoded string) (ok, outdated bool, err error) {
	v.counter.verifications.Add(1)
	return v.PasswordVerifier.Verify(ctx, p, encoded)
}

// wrapHasher returns what counts with counter, or nil for none.
func wrapHasher(counter *HashCounter) func(appaccess.PasswordVerifier) appaccess.PasswordVerifier {
	if counter == nil {
		return nil
	}
	return func(v appaccess.PasswordVerifier) appaccess.PasswordVerifier { return countingVerifier{v, counter} }
}

// WithHashCounter serves counting its password hashes and verifications in
// c, so a test compares the work two sign-in paths do instead of how long
// they take.
func WithHashCounter(c *HashCounter) ServerOption {
	return func(o *serverOptions) { o.hashCounter = c }
}

// WithClock serves with c as the application clock instead of the wall clock.
func WithClock(c clock.Clock) ServerOption {
	return func(o *serverOptions) { o.clock = c }
}

// WithBaseURL serves as if the console's public URL were baseURL, such as
// https://flags.example.com.
func WithBaseURL(baseURL string) ServerOption {
	return func(o *serverOptions) {
		u, err := url.Parse(baseURL)
		if err != nil {
			panic(err)
		}
		o.web.BaseURL = u
	}
}

// WithExperimentalFeatures serves with features switched on, as an instance
// admin would have done. They are on for every server on the same database,
// and stay so: a test that needs one off takes a database of its own.
func WithExperimentalFeatures(features ...access.ExperimentalFeature) ServerOption {
	return func(o *serverOptions) { o.features = append(o.features, features...) }
}

// WithProviderFeatures is WithExperimentalFeatures for every feature an auth
// provider belongs to: GitHub, Google, Yandex ID and OAuth2.
func WithProviderFeatures() ServerOption {
	return WithExperimentalFeatures(access.FeatureGitHub, access.FeatureGoogle, access.FeatureYandex, access.FeatureOAuth2)
}

// SwitchOn switches features on in pool's database.
func SwitchOn(t testing.TB, pool *pgxpool.Pool, features ...access.ExperimentalFeature) {
	t.Helper()
	store := pgaccess.NewStore(pool)
	settings, err := store.AuthSettings(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range features {
		if settings.Features.Has(f) {
			continue
		}
		if err = store.SwitchExperimentalFeature(t.Context(), f, true); err != nil {
			t.Fatal(err)
		}
	}
}

// WithInsecureCookies serves as FLAGNETIC_INSECURE_COOKIES does.
func WithInsecureCookies() ServerOption {
	return func(o *serverOptions) { o.web.InsecureCookies = true }
}

// WithConsole serves the embedded console too, as serve does, its entry
// document naming defaultLocale.
func WithConsole(defaultLocale string) ServerOption {
	return func(o *serverOptions) { o.console = defaultLocale }
}

// defaultHashConcurrency is FLAGNETIC_PASSWORD_HASH_CONCURRENCY's default.
const defaultHashConcurrency = 4

// SecretKey is the secret key of every in-process server.
const SecretKey = "test secret key of the in-process server, 32+ bytes"

// WithPool serves with pool instead of the package's migrated one, such as a
// pool whose PostgreSQL is unreachable.
func WithPool(pool *pgxpool.Pool) ServerOption {
	return func(o *serverOptions) { o.pool = pool }
}

// StartServer serves the public handler until the test ends.
func StartServer(t testing.TB, opts ...ServerOption) *Server {
	t.Helper()
	o := serverOptions{}
	for _, opt := range opts {
		opt(&o)
	}
	if o.pool == nil {
		o.pool = Pool(t)
	}
	if len(o.features) > 0 {
		SwitchOn(t, o.pool, o.features...)
	}
	logs := NewLogSink()
	cfg := defaults(t)
	edge := flaghttp.OptionsFrom(cfg)
	limits := cfg.RateLimits
	for _, change := range o.limits {
		change(&limits)
	}
	reg := metrics.NewRegistry()
	reg.MustRegister(postgres.NewPoolCollector(o.pool))
	edge.Logger, edge.DB, edge.Metrics = logs.Logger(), o.pool, flaghttp.NewMetrics(reg)
	for _, change := range o.edge {
		change(&edge)
	}
	runner := worker.NewRunner(logs.Logger(), reg)
	for _, w := range o.workers {
		if err := runner.Register(w); err != nil {
			t.Fatal(err)
		}
	}
	h := flaghttp.New(edge)
	digest := governance.DigestSlot{Weekday: cfg.DigestWeekday, Hour: cfg.DigestHour}
	if o.digest != nil {
		digest = *o.digest
	}
	c := o.clock
	if c == nil {
		c = clock.System{}
	}
	hold := pgevents.NewIngestHold()
	sinkFault := &pgsinks.Fault{}
	background := compose.Management(h, compose.NewDeps(o.pool, c), reg, compose.Options{
		Keyring: secret.NewKeyring(secret.New(SecretKey)), PasswordHashConcurrency: defaultHashConcurrency, Options: o.web,
		WrapPasswordHasher: wrapHasher(o.hashCounter),
		RulesetLoadFault:   o.fault, IngestHold: hold, SinkFault: sinkFault, RateLimits: limits,
		EventsRetention:       time.Duration(cfg.EventsRetentionDays) * 24 * time.Hour,
		EventsLossWarning:     time.Duration(cfg.EventsLossWarningHours) * time.Hour,
		EventsPartitionsAhead: cfg.EventsPartitionsAhead,
		SDKInventoryRetention: time.Duration(cfg.SDKInventoryRetentionDays) * 24 * time.Hour,
		AliasLinksLimit:       cmp.Or(o.aliasLinksLimit, cfg.AliasLinksLimit),
		FirstExposuresLimit:   cmp.Or(o.firstExposuresLimit, cfg.FirstExposuresLimit),
		WebhookTargets:        o.targets,
		Resolver:              cmp.Or[compose.TargetResolver](o.resolver, reservedNamesResolver{}),
		IDPTransport:          o.idp,
		WebhookTick:           cfg.WebhookTick,
		SinkTick:              cfg.SinkTick,
		SinkLagWarning:        cfg.SinkLagWarning,
		SinkRejectionAttempts: cfg.SinkRejectionAttempts, SinkStopAfterDeadLetters: cfg.SinkStopAfterDeadLetters,
		WebhookSecretOverlap:     cfg.WebhookSecretOverlap,
		AuditExportMaxEntries:    cmp.Or(o.auditExportMax, cfg.AuditExportMaxEntries),
		AuditExportMaxConcurrent: cmp.Or(o.auditExportConcurrent, cfg.AuditExportMaxConcurrent),
		Schedule: compose.Schedule{
			MinLead: cfg.ScheduleMinLead, Tick: cfg.ScheduleTick, MaxFailures: cfg.ScheduleMaxFailures,
		},
		DigestSlot:    digest,
		DefaultLocale: cmp.Or(o.defaultLocale, cfg.DefaultLocale),
		MailRootCAs:   o.mailRoots,
	})
	// A test waits for every mail in flight, as long as one may take.
	closeBackground := func() {
		ctx, cancel := context.WithTimeout(context.Background(), appaccess.MailBound)
		defer cancel()
		background.Close(ctx)
	}
	// Registered first, so it runs once the server below has stopped.
	t.Cleanup(closeBackground)
	for _, w := range background.Workers {
		if err := runner.Register(w); err != nil {
			t.Fatal(err)
		}
	}
	if o.console != "" {
		if _, err := compose.Console(h, o.console); err != nil {
			t.Fatal(err)
		}
	}
	for _, r := range o.routes {
		h.Handle(r.pattern, r.build(h), r.opts...)
	}
	srv := httptest.NewUnstartedServer(h)
	srv.Config = h.HTTPServer()
	srv.Start()
	t.Cleanup(srv.Close)
	listeners := postgres.NewListeners(runner.PanicHook(context.Background()), o.pool, logs.Logger(), reg)
	t.Cleanup(func() { listeners.Stop(10 * time.Second) })
	for _, l := range background.Listeners {
		listeners.Start(l.Channel, l.Handler, o.listen)
	}
	return &Server{
		URL: srv.URL, Logs: logs, edge: h, metrics: metrics.Handler(reg), runner: runner, listeners: listeners,
		background: closeBackground, waitBackground: background.Wait, pool: o.pool, hold: hold, sinkFault: sinkFault,
	}
}

// defaults returns the configuration a replica has when nothing is set.
func defaults(t testing.TB) config.Config {
	t.Helper()
	cfg, err := config.Load(func(k string) (string, bool) {
		if k == "DATABASE_URL" {
			return "postgres://localhost/unused", true
		}
		return "", false
	})
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

// RestartListeners ends the replica's notification listeners and starts them
// again on new connections, as a database failover or restore makes them do.
func (s *Server) RestartListeners(t testing.TB) {
	t.Helper()
	if !s.listeners.Restart(10 * time.Second) {
		t.Fatal("the listeners did not stop in time")
	}
}
