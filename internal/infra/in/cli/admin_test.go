package cli_test

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/identity"
	"github.com/azverinus/flagnetic/internal/infra/in/cli"
	"github.com/azverinus/flagnetic/internal/infra/in/http/management"
	pgaccess "github.com/azverinus/flagnetic/internal/infra/out/postgres/access"
	pgidentity "github.com/azverinus/flagnetic/internal/infra/out/postgres/identity"
	"github.com/azverinus/flagnetic/internal/shared/id"
	"github.com/azverinus/flagnetic/internal/shared/secret"
	"github.com/azverinus/flagnetic/internal/testkit"
)

var tokenValue = regexp.MustCompile(`^fn_pat_[0-9A-Za-z]{40}$`)

func bootstrap(env map[string]string, args ...string) result {
	return run(env, nil, append([]string{"admin", "bootstrap"}, args...)...)
}

func meStatus(t *testing.T, baseURL, token string) int {
	t.Helper()
	c, err := management.NewClientWithResponses(baseURL+management.BaseURL, management.WithRequestEditorFn(
		func(_ context.Context, r *http.Request) error {
			if token != "" {
				r.Header.Set("Authorization", "Bearer "+token)
			}
			return nil
		}))
	if err != nil {
		t.Fatal(err)
	}
	res, err := c.GetMeWithResponse(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode()
}

func TestServeMigratesThenBootstrappedAdminTokenOpensTheManagementAPI(t *testing.T) {
	url := testkit.EmptyDatabase(t)
	r := serve(t, map[string]string{"DATABASE_URL": url})

	b := bootstrap(map[string]string{"DATABASE_URL": url}, "--email", "first@example.com")
	if b.code != 0 {
		t.Fatalf("bootstrap: exit code = %d; stderr:\n%s", b.code, b.stderr)
	}
	token := strings.TrimSpace(b.stdout)
	if !tokenValue.MatchString(token) {
		t.Fatalf("stdout = %q, want the token alone", b.stdout)
	}
	if got := meStatus(t, r.baseURL, token); got != http.StatusOK {
		t.Errorf("GET /me with the token = %d, want 200", got)
	}
	if got := meStatus(t, r.baseURL, ""); got != http.StatusUnauthorized {
		t.Errorf("GET /me without a token = %d, want 401", got)
	}
}

func TestAdminBootstrapRefusesASecondInstanceAdmin(t *testing.T) {
	env := map[string]string{"DATABASE_URL": testkit.EmptyDatabase(t)}
	if r := migrate(env["DATABASE_URL"]); r.code != 0 {
		t.Fatalf("migrate: %s", r.stderr)
	}
	if r := bootstrap(env, "--email", "first@example.com"); r.code != 0 {
		t.Fatalf("first bootstrap: exit code = %d; stderr:\n%s", r.code, r.stderr)
	}
	r := bootstrap(env, "--email", "second@example.com")
	if r.code != 1 || r.stdout != "" {
		t.Errorf("second bootstrap: exit code = %d, stdout = %q; want 1 and nothing", r.code, r.stdout)
	}
	if !strings.Contains(r.stderr, "instance admin already exists") {
		t.Errorf("stderr does not say an instance admin exists:\n%s", r.stderr)
	}
}

func TestAdminBootstrapIfAbsentWritesTheTokenFileOnce(t *testing.T) {
	env := map[string]string{"DATABASE_URL": testkit.EmptyDatabase(t), "FLAGNETIC_ADMIN_PASSWORD": "a long enough password"}
	if r := migrate(env["DATABASE_URL"]); r.code != 0 {
		t.Fatalf("migrate: %s", r.stderr)
	}
	file := filepath.Join(t.TempDir(), "token")
	r := bootstrap(env, "--email", "first@example.com", "--token-file", file, "--if-absent")
	if r.code != 0 || r.stdout != "" {
		t.Fatalf("first run: exit code = %d, stdout = %q; want 0 and the token in the file only; stderr:\n%s", r.code, r.stdout, r.stderr)
	}
	if strings.Contains(r.stderr, "Password:") {
		t.Errorf("a password was printed although FLAGNETIC_ADMIN_PASSWORD gives it:\n%s", r.stderr)
	}
	written, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if !tokenValue.MatchString(strings.TrimSpace(string(written))) {
		t.Errorf("token file = %q, want the token", written)
	}
	if info, err := os.Stat(file); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("token file mode = %v, %v; want 0600", info.Mode().Perm(), err)
	}

	r = bootstrap(env, "--email", "second@example.com", "--token-file", file, "--if-absent")
	if r.code != 0 || r.stdout != "" || !strings.Contains(r.stderr, "nothing done") {
		t.Errorf("second run: exit code = %d, stdout = %q, stderr:\n%s\nwant 0, nothing, and nothing done", r.code, r.stdout, r.stderr)
	}
	if again, _ := os.ReadFile(file); string(again) != string(written) {
		t.Error("the second run changed the token file")
	}
}

func TestAdminBootstrapCreatesNothingWhenItCannotCreateTheTokenFile(t *testing.T) {
	env := map[string]string{"DATABASE_URL": testkit.EmptyDatabase(t), "FLAGNETIC_ADMIN_PASSWORD": "a long enough password"}
	if r := migrate(env["DATABASE_URL"]); r.code != 0 {
		t.Fatalf("migrate: %s", r.stderr)
	}
	dir := t.TempDir()
	existing := filepath.Join(dir, "existing")
	if err := os.WriteFile(existing, []byte("kept\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	for name, file := range map[string]string{
		"a file that exists":       existing,
		"a directory that doesn't": filepath.Join(dir, "missing", "token"),
	} {
		r := bootstrap(env, "--email", "first@example.com", "--token-file", file)
		if r.code != 1 || r.stdout != "" || strings.Contains(r.stderr, "fn_pat_") || !strings.Contains(r.stderr, file) {
			t.Errorf("%s: exit code = %d, stdout = %q, stderr:\n%s\nwant 1, the file named and the token nowhere", name, r.code, r.stdout, r.stderr)
		}
	}
	if kept, _ := os.ReadFile(existing); string(kept) != "kept\n" {
		t.Errorf("the existing file was changed: %q", kept)
	}
	if r := bootstrap(env, "--email", "first@example.com"); r.code != 0 {
		t.Errorf("a bootstrap after the refusals: exit code = %d, want 0 since nothing was created; stderr:\n%s", r.code, r.stderr)
	}
}

// bootstrapToPipe runs bootstrap with a pipe as standard output, as a shell
// does for `flagnetic admin bootstrap | tee log` or a redirect to a file in
// a deploy log, and returns the exit code, what stderr said and what reached
// the pipe.
func bootstrapToPipe(t *testing.T, env map[string]string, args ...string) (code int, stderr, piped string) {
	t.Helper()
	pr, pw, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pr.Close() })
	var errBuf bytes.Buffer
	lookup := func(k string) (string, bool) {
		v, ok := env[k]
		if !ok && k == "FLAGNETIC_SECRET_KEY" {
			return secretKey, true
		}
		return v, ok
	}
	code = cli.Main(append([]string{"admin", "bootstrap"}, args...), lookup, pw, &errBuf, make(chan os.Signal))
	if err = pw.Close(); err != nil {
		t.Fatal(err)
	}
	out, err := io.ReadAll(pr)
	if err != nil {
		t.Fatal(err)
	}
	recordSecrets(env, args, string(out)+errBuf.String())
	return code, errBuf.String(), string(out)
}

func TestAdminBootstrapRefusesToPrintTheTokenToAStandardOutputThatIsNotATerminal(t *testing.T) {
	env := map[string]string{"DATABASE_URL": testkit.EmptyDatabase(t), "FLAGNETIC_ADMIN_PASSWORD": "a long enough password"}
	if r := migrate(env["DATABASE_URL"]); r.code != 0 {
		t.Fatalf("migrate: %s", r.stderr)
	}

	code, stderr, piped := bootstrapToPipe(t, env, "--email", "first@example.com")
	if code != 2 || piped != "" || strings.Contains(stderr, "fn_pat_") || !strings.Contains(stderr, "--token-file") {
		t.Fatalf("exit code = %d, stdout = %q, stderr:\n%s\nwant 2, nothing on stdout and --token-file named", code, piped, stderr)
	}

	// Nothing was created, so the same command with a token file succeeds.
	file := filepath.Join(t.TempDir(), "token")
	code, stderr, piped = bootstrapToPipe(t, env, "--email", "first@example.com", "--token-file", file)
	if code != 0 || piped != "" {
		t.Fatalf("with --token-file: exit code = %d, stdout = %q, stderr:\n%s\nwant 0 and nothing on stdout", code, piped, stderr)
	}
	if written, _ := os.ReadFile(file); !tokenValue.MatchString(strings.TrimSpace(string(written))) {
		t.Errorf("token file = %q, want the token", written)
	}
}

func TestAdminBootstrapPrintsAGeneratedPasswordOnce(t *testing.T) {
	env := map[string]string{"DATABASE_URL": testkit.EmptyDatabase(t)}
	if r := migrate(env["DATABASE_URL"]); r.code != 0 {
		t.Fatalf("migrate: %s", r.stderr)
	}
	r := bootstrap(env, "--email", "first@example.com", "--name", "First Admin")
	if r.code != 0 {
		t.Fatalf("exit code = %d; stderr:\n%s", r.code, r.stderr)
	}
	if !regexp.MustCompile(`(?m)^Password: [0-9A-Za-z]{24}$`).MatchString(r.stderr) {
		t.Errorf("stderr does not show a generated password:\n%s", r.stderr)
	}
	if strings.Contains(r.stdout, "Password") {
		t.Errorf("the password reached stdout: %q", r.stdout)
	}
}

func TestAdminBootstrapRefusesAWrongCommandLine(t *testing.T) {
	env := map[string]string{"DATABASE_URL": testkit.EmptyDatabase(t)}
	for name, args := range map[string][]string{
		"no email":        {"admin", "bootstrap"},
		"unknown flag":    {"admin", "bootstrap", "--email", "a@example.com", "--admin"},
		"stray argument":  {"admin", "bootstrap", "--email", "a@example.com", "extra"},
		"invalid email":   {"admin", "bootstrap", "--email", "not-an-email"},
		"unknown command": {"admin", "lock"},
		"no command":      {"admin"},
	} {
		if name == "invalid email" {
			if r := migrate(env["DATABASE_URL"]); r.code != 0 {
				t.Fatalf("migrate: %s", r.stderr)
			}
		}
		if r := run(env, nil, args...); r.code != 2 || r.stdout != "" {
			t.Errorf("%s: exit code = %d, stdout = %q; want 2 and nothing", name, r.code, r.stdout)
		}
	}
	if r := run(nil, nil, "admin", "help"); r.code != 0 || !strings.Contains(r.stdout, "bootstrap") {
		t.Errorf("admin help: exit code = %d, stdout = %q", r.code, r.stdout)
	}
}

func TestAdminBootstrapRefusesAnUnmigratedDatabase(t *testing.T) {
	r := bootstrap(map[string]string{"DATABASE_URL": testkit.EmptyDatabase(t)}, "--email", "first@example.com")
	if r.code != 1 || !strings.Contains(r.stderr, "flagnetic migrate") {
		t.Errorf("exit code = %d, stderr:\n%s\nwant 1 and the advice to migrate", r.code, r.stderr)
	}
}

// adminPassword is the FLAGNETIC_ADMIN_PASSWORD of the admin command tests.
const adminPassword = "lantern-quartz-meadow-2291"

// signIn signs in to the replica at baseURL, failing the test unless the
// member signs in.
func signIn(t *testing.T, baseURL, email, password string) *testkit.Browser {
	t.Helper()
	b := testkit.NewBrowser(t, baseURL)
	b.SignIn(t, email, password)
	return b
}

// cliAudit returns the audit entries the command line made, as
// "actor action entity-key", read by the instance admin b is signed in as.
func cliAudit(t *testing.T, b *testkit.Browser) []string {
	t.Helper()
	kind := management.ActorKind("cli")
	res, err := b.ListAuditEntriesWithResponse(t.Context(), &management.ListAuditEntriesParams{ActorKind: &management.AuditActorKind{kind}})
	if err != nil || res.JSON200 == nil {
		t.Fatalf("GET /audit: %v", err)
	}
	var out []string
	for _, e := range res.JSON200.Items {
		out = append(out, e.Actor.Name+" "+e.Action+" "+e.Entity.Key)
	}
	return out
}

func TestAdminCreateMakesInstanceAdminsWhoCanSignIn(t *testing.T) {
	url := testkit.EmptyDatabase(t)
	if r := migrate(url); r.code != 0 {
		t.Fatalf("migrate: %s", r.stderr)
	}
	env := map[string]string{"DATABASE_URL": url, "FLAGNETIC_ADMIN_PASSWORD": adminPassword}
	r := run(env, nil, "admin", "create", "--email", "first@example.com", "--name", "First Admin")
	if r.code != 0 || r.stdout != "" {
		t.Fatalf("create with a password: exit code = %d, stdout = %q; want 0 and nothing; stderr:\n%s", r.code, r.stdout, r.stderr)
	}
	generated := run(map[string]string{"DATABASE_URL": url}, nil, "admin", "create", "--email", "second@example.com")
	shown := regexp.MustCompile(`(?m)^Password: ([0-9A-Za-z]{24})$`).FindStringSubmatch(generated.stderr)
	if generated.code != 0 || shown == nil || generated.stdout != "" {
		t.Fatalf("create without a password: exit code = %d, stdout = %q, stderr:\n%s\nwant the generated password once on stderr, as bootstrap shows it",
			generated.code, generated.stdout, generated.stderr)
	}
	password := shown[1]
	testkit.RecordSecret(password)
	dup := run(env, nil, "admin", "create", "--email", "FIRST@example.com")
	if dup.code != 1 || dup.stdout != "" || !strings.Contains(dup.stderr, "already") {
		t.Errorf("a second member with the email: exit code = %d, stdout = %q, stderr:\n%s\nwant 1 and already", dup.code, dup.stdout, dup.stderr)
	}

	srv := serve(t, map[string]string{"DATABASE_URL": url})
	first := signIn(t, srv.baseURL, "first@example.com", adminPassword)
	me, err := first.GetMeWithResponse(t.Context())
	if err != nil || me.JSON200 == nil || me.JSON200.Member.DisplayName != "First Admin" || !me.JSON200.Member.InstanceAdmin ||
		me.JSON200.Member.Status != management.MemberStatusActive {
		t.Errorf("GET /me = %+v, %v; want the active instance admin First Admin", me.JSON200, err)
	}
	signIn(t, srv.baseURL, "second@example.com", password)
	audit := cliAudit(t, first)
	for _, want := range []string{"flagnetic admin create member.created first@example.com", "flagnetic admin create member.created second@example.com"} {
		if !slices.Contains(audit, want) {
			t.Errorf("command line audit = %q, want %q", audit, want)
		}
	}
}

func TestAdminCreateRefusesAWeakPassword(t *testing.T) {
	url := testkit.EmptyDatabase(t)
	if r := migrate(url); r.code != 0 {
		t.Fatalf("migrate: %s", r.stderr)
	}
	for password, rule := range map[string]string{
		"short-pw-11":                  "length",
		strings.Repeat("x", 129):       "length",
		strings.Repeat("ж", 129):       "length",
		"Marguerite.Duras":             "email",
		"xx-MARGUERITE.DURAS-password": "email",
		"password1234":                 "common",
		"QWERTYUIOPASDFGHJKL":          "common",
	} {
		r := run(map[string]string{"DATABASE_URL": url, "FLAGNETIC_ADMIN_PASSWORD": password}, nil,
			"admin", "create", "--email", "marguerite.duras@example.com")
		if r.code != 2 || r.stdout != "" || !strings.Contains(r.stderr, "weak_password ("+rule+")") {
			t.Errorf("%.20q: exit code = %d, stdout = %q, stderr:\n%s\nwant 2 naming the %s rule", password, r.code, r.stdout, r.stderr, rule)
		}
	}
	for i, password := range []string{strings.Repeat("ж", 128), strings.Repeat("ж", 12)} {
		r := run(map[string]string{"DATABASE_URL": url, "FLAGNETIC_ADMIN_PASSWORD": password}, nil,
			"admin", "create", "--email", "admin"+strconv.Itoa(i)+"@example.com")
		if r.code != 0 {
			t.Errorf("%d code points: exit code = %d, stderr:\n%s; want accepted", len([]rune(password)), r.code, r.stderr)
		}
	}
}

func TestAChangedPasswordMinLengthRejectsAShorterPassword(t *testing.T) {
	url := testkit.EmptyDatabase(t)
	if r := migrate(url); r.code != 0 {
		t.Fatalf("migrate: %s", r.stderr)
	}
	pool, err := pgxpool.New(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	settings := access.DefaultAuthSettings
	settings.PasswordMinLength = 16
	if err := pgaccess.NewStore(pool).SaveAuthSettings(t.Context(), settings); err != nil {
		t.Fatal(err)
	}

	r := run(map[string]string{"DATABASE_URL": url, "FLAGNETIC_ADMIN_PASSWORD": "Qz7!kR2@mLx9"}, nil,
		"admin", "create", "--email", "short@example.com")
	if r.code != 2 || !strings.Contains(r.stderr, "weak_password (length)") {
		t.Errorf("12 characters under a minimum of 16: exit code = %d, stderr:\n%s\nwant 2 naming the length rule", r.code, r.stderr)
	}
	r = run(map[string]string{"DATABASE_URL": url, "FLAGNETIC_ADMIN_PASSWORD": "Qz7!kR2@mLx9Vt5#"}, nil,
		"admin", "create", "--email", "long@example.com")
	if r.code != 0 {
		t.Errorf("16 characters under a minimum of 16: exit code = %d, stderr:\n%s\nwant accepted", r.code, r.stderr)
	}
}

func TestAdminPromoteMakesAMemberAnInstanceAdmin(t *testing.T) {
	url := testkit.EmptyDatabase(t)
	if r := migrate(url); r.code != 0 {
		t.Fatalf("migrate: %s", r.stderr)
	}
	pool, err := pgxpool.New(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	plain := testkit.NewMember(t, pool, testkit.WithEmail("plain@example.com"))
	srv := serve(t, map[string]string{"DATABASE_URL": url})
	isAdmin := func() bool {
		me, err := signIn(t, srv.baseURL, plain.Email, plain.Password).GetMeWithResponse(t.Context())
		if err != nil || me.JSON200 == nil {
			t.Fatalf("GET /me: %v", err)
		}
		return me.JSON200.Member.InstanceAdmin
	}
	if isAdmin() {
		t.Fatal("the member is an instance admin before being promoted")
	}
	for range 2 {
		if r := run(map[string]string{"DATABASE_URL": url}, nil, "admin", "promote", "--email", "Plain@Example.com"); r.code != 0 || r.stdout != "" {
			t.Fatalf("promote: exit code = %d, stdout = %q; stderr:\n%s", r.code, r.stdout, r.stderr)
		}
	}
	if !isAdmin() {
		t.Error("the member is no instance admin after being promoted")
	}
	if r := run(map[string]string{"DATABASE_URL": url}, nil, "admin", "promote", "--email", "nobody@example.com"); r.code != 1 ||
		!strings.Contains(r.stderr, "no member") {
		t.Errorf("an unknown email: exit code = %d, stderr:\n%s\nwant 1 and no member", r.code, r.stderr)
	}
	audit := cliAudit(t, signIn(t, srv.baseURL, plain.Email, plain.Password))
	if want := []string{"flagnetic admin promote member.promoted plain@example.com"}; !slices.Equal(audit, want) {
		t.Errorf("command line audit = %q, want %q: promoting an instance admin again records nothing", audit, want)
	}
}

func TestAdminPromoteRefusesAMemberWhoIsNotActive(t *testing.T) {
	url := testkit.EmptyDatabase(t)
	if r := migrate(url); r.code != 0 {
		t.Fatalf("migrate: %s", r.stderr)
	}
	pool, err := pgxpool.New(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	admin := testkit.NewMember(t, pool, testkit.WithEmail("admin@example.com"))
	testkit.NewMember(t, pool, testkit.WithEmail("invited@example.com"), testkit.WithStatus(access.MemberInvited))
	testkit.NewMember(t, pool, testkit.WithEmail("gone@example.com"), testkit.WithStatus(access.MemberDeactivated))
	if r := run(map[string]string{"DATABASE_URL": url}, nil, "admin", "promote", "--email", admin.Email); r.code != 0 {
		t.Fatalf("promote the observer: %s", r.stderr)
	}
	srv := serve(t, map[string]string{"DATABASE_URL": url})

	for email, code := range map[string]string{"invited@example.com": "member_invited", "gone@example.com": "member_deactivated"} {
		r := run(map[string]string{"DATABASE_URL": url}, nil, "admin", "promote", "--email", email)
		if r.code != 1 || r.stdout != "" || !strings.Contains(r.stderr, code) {
			t.Errorf("promote %s: exit code = %d, stderr:\n%s\nwant 1 naming %s", email, r.code, r.stderr, code)
		}
	}
	audit := cliAudit(t, signIn(t, srv.baseURL, admin.Email, admin.Password))
	if want := []string{"flagnetic admin promote member.promoted admin@example.com"}; !slices.Equal(audit, want) {
		t.Errorf("command line audit = %q, want %q: a refused promotion records nothing", audit, want)
	}
}

func TestAdminBootstrapSetsALocalCredential(t *testing.T) {
	t.Run("from FLAGNETIC_ADMIN_PASSWORD", func(t *testing.T) {
		url := testkit.EmptyDatabase(t)
		if r := migrate(url); r.code != 0 {
			t.Fatalf("migrate: %s", r.stderr)
		}
		r := bootstrap(map[string]string{"DATABASE_URL": url, "FLAGNETIC_ADMIN_PASSWORD": adminPassword}, "--email", "first@example.com")
		if r.code != 0 || !tokenValue.MatchString(strings.TrimSpace(r.stdout)) {
			t.Fatalf("exit code = %d, stdout = %q; want the token alone", r.code, r.stdout)
		}
		if strings.Contains(r.stdout+r.stderr, adminPassword) {
			t.Error("the password was printed")
		}
		srv := serve(t, map[string]string{"DATABASE_URL": url})
		audit := cliAudit(t, signIn(t, srv.baseURL, "first@example.com", adminPassword))
		for _, want := range []string{"flagnetic admin bootstrap member.created first@example.com", "flagnetic admin bootstrap api_token.created bootstrap"} {
			if !slices.Contains(audit, want) {
				t.Errorf("command line audit = %q, want %q", audit, want)
			}
		}
	})
	t.Run("generated", func(t *testing.T) {
		url := testkit.EmptyDatabase(t)
		if r := migrate(url); r.code != 0 {
			t.Fatalf("migrate: %s", r.stderr)
		}
		r := bootstrap(map[string]string{"DATABASE_URL": url}, "--email", "first@example.com")
		m := regexp.MustCompile(`(?m)^Password: ([0-9A-Za-z]{24})$`).FindStringSubmatch(r.stderr)
		if r.code != 0 || m == nil {
			t.Fatalf("exit code = %d, stderr:\n%s\nwant a generated password", r.code, r.stderr)
		}
		signIn(t, serve(t, map[string]string{"DATABASE_URL": url}).baseURL, "first@example.com", m[1])
	})
}

func TestAdminBootstrapRefusesAWeakPasswordBeforeCreatingAnything(t *testing.T) {
	url := testkit.EmptyDatabase(t)
	if r := migrate(url); r.code != 0 {
		t.Fatalf("migrate: %s", r.stderr)
	}
	file := filepath.Join(t.TempDir(), "token")
	r := bootstrap(map[string]string{"DATABASE_URL": url, "FLAGNETIC_ADMIN_PASSWORD": "first-password"}, "--email", "first@example.com", "--token-file", file)
	if r.code != 2 || r.stdout != "" || !strings.Contains(r.stderr, "weak_password (email)") {
		t.Errorf("exit code = %d, stdout = %q, stderr:\n%s\nwant 2 naming the email rule", r.code, r.stdout, r.stderr)
	}
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Errorf("the token file was left behind: %v", err)
	}
	if r := bootstrap(map[string]string{"DATABASE_URL": url, "FLAGNETIC_ADMIN_PASSWORD": adminPassword}, "--email", "first@example.com"); r.code != 0 {
		t.Errorf("a bootstrap after the refusal: exit code = %d, want 0 since nothing was created; stderr:\n%s", r.code, r.stderr)
	}
}

// lockEveryoneOut makes the instance refuse every password: an auth provider
// that cannot sign anybody in, corp.example enforced to it, and local login
// disabled. It writes through the repositories, as an
// instance admin would have through the API before the provider broke.
func lockEveryoneOut(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	in, err := identity.CheckProviderInput(identity.ProviderInput{
		Slug: "broken", Kind: identity.KindOIDC, DisplayName: "Broken", Enabled: new(true), Domains: []string{"corp.example"},
		OIDC: identity.OIDCInput{Issuer: new("https://idp.invalid"), ClientID: new("flagnetic"), ClientSecret: new(secret.New("unused"))},
	})
	if err != nil {
		t.Fatal(err)
	}
	var raw [16]byte
	copy(raw[:], "broken-provider!")
	if err = pgidentity.NewStore(pool).CreateProvider(t.Context(), identity.New(id.FromBytes[identity.Provider](raw), in, "sealed", testkit.Start)); err != nil {
		t.Fatal(err)
	}
	s := access.DefaultAuthSettings
	s.LocalLoginEnabled, s.PasskeySignInEnabled, s.PasskeyRequired = false, false, access.PasskeyRequiredEveryone
	s.SSOEnforcedDomains = []access.EnforcedDomain{{Domain: "corp.example", Provider: "broken"}}
	if err = pgaccess.NewStore(pool).SaveAuthSettings(t.Context(), s); err != nil {
		t.Fatal(err)
	}
}

// signInStatus is the status of a password sign-in as email with password.
func signInStatus(t *testing.T, baseURL, email, password string) int {
	t.Helper()
	res, err := testkit.NewBrowser(t, baseURL).SignInWithResponse(t.Context(), management.SignInRequest{Email: email, Password: password})
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode()
}

func TestAdminUnlockReopensLocalLoginAndLiftsLockouts(t *testing.T) {
	url := testkit.EmptyDatabase(t)
	if r := migrate(url); r.code != 0 {
		t.Fatalf("migrate: %s", r.stderr)
	}
	pool, err := pgxpool.New(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	admin := testkit.NewMember(t, pool, testkit.AsInstanceAdmin(), testkit.WithEmail("first@corp.example"))
	locked := testkit.NewMember(t, pool, testkit.WithEmail("locked@example.com"))
	srv := serve(t, map[string]string{"DATABASE_URL": url})
	for range 5 {
		if got := signInStatus(t, srv.baseURL, locked.Email, "not the password at all"); got != http.StatusUnauthorized {
			t.Fatalf("a wrong password = %d, want 401", got)
		}
	}
	if got := signInStatus(t, srv.baseURL, locked.Email, locked.Password); got == http.StatusOK {
		t.Fatal("the right password signed in although five wrong ones locked the email")
	}
	lockEveryoneOut(t, pool)
	testkit.SwitchOn(t, pool, access.FeatureOAuth2)
	if !waitFor(func() bool { return signInStatus(t, srv.baseURL, admin.Email, admin.Password) == http.StatusForbidden }) {
		t.Fatal("the running server never refused the instance admin's password")
	}

	r := run(map[string]string{"DATABASE_URL": url}, nil, "admin", "unlock")
	if r.code != 0 || r.stdout != "" {
		t.Fatalf("unlock: exit code = %d, stdout = %q; stderr:\n%s", r.code, r.stdout, r.stderr)
	}
	for _, want := range []string{"local login enabled", "passkey sign-in enabled", "passkeys no longer required", "1 SSO-enforced domain(s) lifted", "1 lockout(s) cleared"} {
		if !strings.Contains(r.stderr, want) {
			t.Errorf("stderr does not say %q:\n%s", want, r.stderr)
		}
	}
	if !waitFor(func() bool { return signInStatus(t, srv.baseURL, admin.Email, admin.Password) == http.StatusOK }) {
		t.Fatal("the instance admin cannot sign in with their password after the unlock")
	}
	if got := signInStatus(t, srv.baseURL, locked.Email, locked.Password); got != http.StatusOK {
		t.Errorf("the member locked out signs in = %d, want 200", got)
	}
	b := signIn(t, srv.baseURL, admin.Email, admin.Password)
	settings, err := b.GetAuthSettingsWithResponse(t.Context())
	if err != nil || settings.JSON200 == nil {
		t.Fatalf("GET /instance/auth-settings: %v", err)
	}
	if passkeys := settings.JSON200.PasskeySignInEnabled; !settings.JSON200.LocalLoginEnabled || passkeys == nil || !*passkeys || len(settings.JSON200.SsoEnforcedDomains) != 0 {
		t.Errorf("settings after the unlock = %+v, want local login and passkey sign-in on and no enforced domain", settings.JSON200)
	}

	if me, err := b.GetMeWithResponse(t.Context()); err != nil || me.JSON200 == nil ||
		!slices.Equal(me.JSON200.ExperimentalFeatures, []management.ExperimentalFeatureName{management.ExperimentalFeatureNameOauth2}) {
		t.Errorf("GET /me after the unlock = %s, %v; want the experimental features left as they were", me.Body, err)
	}

	again := run(map[string]string{"DATABASE_URL": url}, nil, "admin", "unlock")
	if again.code != 0 || !strings.Contains(again.stderr, "local login was enabled already; passkey sign-in was enabled already; passkeys were not required; 0 SSO-enforced domain(s) lifted; 0 lockout(s) cleared") {
		t.Errorf("a second unlock: exit code = %d; stderr:\n%s", again.code, again.stderr)
	}
	if bad := run(map[string]string{"DATABASE_URL": url}, nil, "admin", "unlock", "--force"); bad.code != 2 {
		t.Errorf("unlock with an argument: exit code = %d, want 2", bad.code)
	}
	want := []string{"flagnetic admin unlock auth_settings.unlocked instance", "flagnetic admin unlock auth_settings.unlocked instance"}
	if audit := cliAudit(t, b); !slices.Equal(audit, want) {
		t.Errorf("command line audit = %q, want %q: every unlock is recorded", audit, want)
	}
	assertUnlockEntry(t, b)
}

// assertUnlockEntry checks the first unlock's audit entry: the settings
// before and after, and the lockout cleared.
func assertUnlockEntry(t *testing.T, b *testkit.Browser) {
	t.Helper()
	action := "auth_settings.unlocked"
	res, err := b.ListAuditEntriesWithResponse(t.Context(), &management.ListAuditEntriesParams{Action: &management.AuditAction{action}})
	if err != nil || res.JSON200 == nil || len(res.JSON200.Items) != 2 {
		t.Fatalf("GET /audit: %v", err)
	}
	first := res.JSON200.Items[len(res.JSON200.Items)-1]
	before, _ := first.Before.(map[string]any)
	after, _ := first.After.(map[string]any)
	if before["local_login_enabled"] != false || after["local_login_enabled"] != true || after["lockouts_cleared"] != float64(1) {
		t.Errorf("entry before %v, after %v; want local login off then on, one lockout cleared", before, after)
	}
	if before["passkey_sign_in_enabled"] != false || after["passkey_sign_in_enabled"] != true {
		t.Errorf("entry before %v, after %v; want passkey sign-in off then on", before, after)
	}
	if before["passkey_required"] != "everyone" || after["passkey_required"] != "off" {
		t.Errorf("entry before %v, after %v; want a passkey required of everyone, then of nobody", before, after)
	}
	if domains, _ := before["sso_enforced_domains"].([]any); len(domains) != 1 {
		t.Errorf("enforced domains before = %v, want one", before["sso_enforced_domains"])
	}
	if domains, _ := after["sso_enforced_domains"].([]any); len(domains) != 0 {
		t.Errorf("enforced domains after = %v, want none", after["sso_enforced_domains"])
	}
}

// addPasskeys registers a passkey of m for each name, on an instance served
// from pool at a public address.
func addPasskeys(t *testing.T, pool *pgxpool.Pool, m testkit.Member, names ...string) {
	t.Helper()
	const origin = "http://localhost:8080"
	b := signIn(t, testkit.StartServer(t, testkit.WithPool(pool), testkit.WithBaseURL(origin),
		testkit.WithExperimentalFeatures(access.FeaturePasskeys)).URL, m.Email, m.Password)
	for _, name := range names {
		begun, err := b.BeginMyPasskeyRegistrationWithResponse(t.Context())
		if err != nil || begun.JSON200 == nil {
			t.Fatalf("POST /me/passkeys/options: %v", err)
		}
		created := testkit.NewSyncedAuthenticator(origin).Create(t, *begun.JSON200)
		res, err := b.RegisterMyPasskeyWithResponse(t.Context(), management.PasskeyCreate{Credential: created, Name: &name})
		if err != nil || res.JSON201 == nil {
			t.Fatalf("POST /me/passkeys: %v", err)
		}
	}
}

func TestAdminResetPasskeysLetsAMemberInWithTheirPasswordAgain(t *testing.T) {
	url := testkit.EmptyDatabase(t)
	if r := migrate(url); r.code != 0 {
		t.Fatalf("migrate: %s", r.stderr)
	}
	pool, err := pgxpool.New(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	admin := testkit.NewMember(t, pool, testkit.AsInstanceAdmin(), testkit.WithEmail("first@example.com"))
	other := testkit.NewMember(t, pool, testkit.WithEmail("other@example.com"))
	addPasskeys(t, pool, admin, "Laptop", "Phone")
	addPasskeys(t, pool, other, "Tablet")
	// Served without a base URL, the instance can verify no passkey.
	srv := serve(t, map[string]string{"DATABASE_URL": url})
	if got := signInStatus(t, srv.baseURL, admin.Email, admin.Password); got != http.StatusUnauthorized {
		t.Fatalf("the password of a member who holds passkeys = %d, want 401", got)
	}

	for _, want := range []string{"2 passkey(s)", "0 passkey(s)"} {
		r := run(map[string]string{"DATABASE_URL": url}, nil, "admin", "reset-passkeys", "First@Example.com")
		if r.code != 0 || r.stdout != "" || !strings.Contains(r.stderr, want) {
			t.Fatalf("reset-passkeys: exit code = %d, stdout = %q, want 0 and %q; stderr:\n%s", r.code, r.stdout, want, r.stderr)
		}
	}
	b := signIn(t, srv.baseURL, admin.Email, admin.Password)
	audit := cliAudit(t, b)
	slices.Sort(audit)
	want := []string{"flagnetic admin reset-passkeys passkey.removed Laptop", "flagnetic admin reset-passkeys passkey.removed Phone"}
	if !slices.Equal(audit, want) {
		t.Errorf("command line audit = %q, want %q", audit, want)
	}
	if got := signInStatus(t, srv.baseURL, other.Email, other.Password); got != http.StatusUnauthorized {
		t.Errorf("the password of another member who holds one = %d, want 401 still", got)
	}
	// It works while passkeys are switched off too.
	if off, err := b.SwitchExperimentalFeatureWithResponse(t.Context(), "passkeys", management.ExperimentalFeatureSwitch{}); err != nil || off.JSON200 == nil {
		t.Fatalf("switching passkeys off: %s, %v", off.Body, err)
	}
	if r := run(map[string]string{"DATABASE_URL": url}, nil, "admin", "reset-passkeys", other.Email); r.code != 0 || !strings.Contains(r.stderr, "1 passkey(s)") {
		t.Errorf("reset-passkeys while passkeys are off: exit code = %d, stderr:\n%s\nwant 0 and 1 passkey", r.code, r.stderr)
	}

	if r := run(map[string]string{"DATABASE_URL": url}, nil, "admin", "reset-passkeys", "nobody@example.com"); r.code != 1 || !strings.Contains(r.stderr, "no member") {
		t.Errorf("an unknown email: exit code = %d, stderr:\n%s\nwant 1 and no member", r.code, r.stderr)
	}
	for _, args := range [][]string{nil, {""}, {"a@example.com", "b@example.com"}, {"--email", "a@example.com"}} {
		if r := run(map[string]string{"DATABASE_URL": url}, nil, append([]string{"admin", "reset-passkeys"}, args...)...); r.code != 2 {
			t.Errorf("reset-passkeys %q: exit code = %d, want 2", args, r.code)
		}
	}
}
