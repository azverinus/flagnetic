// Package experiments is the PostgreSQL repository of the experiments
// context.
package experiments

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	appexperiments "github.com/azverinus/flagnetic/internal/app/experiments"
	"github.com/azverinus/flagnetic/internal/domain/access"
	"github.com/azverinus/flagnetic/internal/domain/experiments"
	"github.com/azverinus/flagnetic/internal/domain/flags"
	"github.com/azverinus/flagnetic/internal/domain/workspace"
	"github.com/azverinus/flagnetic/internal/infra/out/postgres/projectrow"
	"github.com/azverinus/flagnetic/internal/pkg/pgxtx"
	apperrors "github.com/azverinus/flagnetic/internal/shared/errors"
	"github.com/azverinus/flagnetic/internal/shared/id"
)

// Store is the repository of experiments.
type Store struct {
	pool *pgxpool.Pool
}

// NewStore returns the repository on pool.
func NewStore(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

func (s *Store) db(ctx context.Context) pgxtx.DB { return pgxtx.Querier(ctx, s.pool) }

// LockProject locks project's row for the unit of work, or answers
// appexperiments.ErrNotFound when there is none. It is the lock the flags
// context's writes take, so the two contexts' writes of a project run one
// at a time.
func (s *Store) LockProject(ctx context.Context, project workspace.ProjectID) error {
	var one int
	err := s.db(ctx).QueryRow(ctx, `SELECT 1 FROM projects WHERE id = $1 FOR NO KEY UPDATE`, project.Bytes()).Scan(&one)
	if errors.Is(err, pgx.ErrNoRows) {
		return appexperiments.ErrNotFound
	}
	if err != nil {
		return fmt.Errorf("locking a project: %w", err)
	}
	projectrow.MarkHeld(ctx, project)
	return nil
}

// weightDoc is a weight as the experiments table stores it.
type weightDoc struct {
	Variation string `json:"variation"`
	Weight    int    `json:"weight"`
}

// CreateExperiment stores e. Only an import creates an experiment past its
// draft, with the decision a stop recorded.
func (s *Store) CreateExperiment(ctx context.Context, e experiments.Experiment) error {
	docs := make([]weightDoc, len(e.Variations))
	for i, w := range e.Variations {
		docs[i] = weightDoc(w)
	}
	variations, err := json.Marshal(docs)
	if err != nil {
		return err
	}
	outcome, winner, note := decisionColumns(e.Decision)
	_, err = s.db(ctx).Exec(ctx, `
		INSERT INTO experiments (id, project_id, key, name, hypothesis, owner_id, tags, flag_id, unit_type, variations,
		    traffic_allocation, inclusion_salt, variation_salt, status, expected_end_at, started_at, stopped_at,
		    archived_at, created_by, created_at, updated_at, version, decision_outcome, decision_winner, decision_note)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25)`,
		e.ID.Bytes(), e.Project.Bytes(), e.Key, e.Name, e.Hypothesis, e.Owner.Bytes(), e.Tags, e.Flag.Bytes(), e.UnitType,
		variations, e.TrafficAllocation, e.InclusionSalt, e.VariationSalt, string(e.Status), e.ExpectedEndAt, e.StartedAt,
		e.StoppedAt, e.ArchivedAt, optionalMember(e.CreatedBy), e.CreatedAt, e.UpdatedAt, e.Version, outcome, winner, note)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "experiments_project_id_key_key" {
		return apperrors.Conflict("already_exists", "the project has an experiment with this key already").WithCause(err)
	}
	return err
}

// decisionColumns are the values of the decision columns for d: all null for
// none, the winner null for a removal.
func decisionColumns(d *experiments.Decision) (outcome, winner, note any) {
	if d == nil {
		return nil, nil, nil
	}
	outcome, note = string(d.Outcome), d.Note
	if d.WinnerVariation != "" {
		winner = d.WinnerVariation
	}
	return outcome, winner, note
}

func optionalMember(m *access.MemberID) any {
	if m == nil {
		return nil
	}
	return m.Bytes()
}

// ExperimentSalts returns both salts of every experiment of project.
func (s *Store) ExperimentSalts(ctx context.Context, project workspace.ProjectID) ([]string, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT inclusion_salt FROM experiments WHERE project_id = $1
		UNION ALL
		SELECT variation_salt FROM experiments WHERE project_id = $1`, project.Bytes())
	if err != nil {
		return nil, fmt.Errorf("reading the salts of experiments: %w", err)
	}
	salts, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, fmt.Errorf("reading the salts of experiments: %w", err)
	}
	return salts, nil
}

const columns = `e.id, e.project_id, e.key, e.name, e.hypothesis, e.owner_id, e.tags, e.flag_id, f.key, e.unit_type,
	e.variations, e.traffic_allocation, e.inclusion_salt, e.variation_salt, e.status, e.expected_end_at, e.started_at,
	e.stopped_at, e.archived_at, e.created_by, e.created_at, e.updated_at, e.version, e.decision_outcome,
	e.decision_winner, e.decision_note`

// from joins an experiment to its flag, whose key it carries.
const from = ` FROM experiments e JOIN flags f ON f.id = e.flag_id`

func scan(row pgx.Row) (experiments.Experiment, error) {
	var (
		e                                experiments.Experiment
		ek, pk, owner, fk                [16]byte
		createdBy                        *[16]byte
		status                           string
		variations                       []byte
		expectedEnd                      *time.Time
		startedAt, stoppedAt, archivedAt *time.Time
		outcome, winner, note            *string
	)
	if err := row.Scan(&ek, &pk, &e.Key, &e.Name, &e.Hypothesis, &owner, &e.Tags, &fk, &e.FlagKey, &e.UnitType,
		&variations, &e.TrafficAllocation, &e.InclusionSalt, &e.VariationSalt, &status, &expectedEnd, &startedAt,
		&stoppedAt, &archivedAt, &createdBy, &e.CreatedAt, &e.UpdatedAt, &e.Version, &outcome, &winner, &note); err != nil {
		return experiments.Experiment{}, err
	}
	var docs []weightDoc
	if err := json.Unmarshal(variations, &docs); err != nil {
		return experiments.Experiment{}, fmt.Errorf("decoding weights: %w", err)
	}
	for _, d := range docs {
		e.Variations = append(e.Variations, experiments.Weight(d))
	}
	e.ID, e.Project = id.FromBytes[experiments.Experiment](ek), id.FromBytes[workspace.Project](pk)
	e.Owner, e.Flag = id.FromBytes[access.Member](owner), id.FromBytes[flags.Flag](fk)
	e.Status = experiments.Status(status)
	e.ExpectedEndAt, e.StartedAt, e.StoppedAt, e.ArchivedAt = utc(expectedEnd), utc(startedAt), utc(stoppedAt), utc(archivedAt)
	e.CreatedAt, e.UpdatedAt = e.CreatedAt.UTC(), e.UpdatedAt.UTC()
	if createdBy != nil {
		m := id.FromBytes[access.Member](*createdBy)
		e.CreatedBy = &m
	}
	if outcome != nil {
		e.Decision = &experiments.Decision{Outcome: experiments.Outcome(*outcome)}
		if winner != nil {
			e.Decision.WinnerVariation = *winner
		}
		if note != nil {
			e.Decision.Note = *note
		}
	}
	if e.Tags == nil {
		e.Tags = []string{}
	}
	return e, nil
}

func utc(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	u := t.UTC()
	return &u
}

// ExperimentByKey returns project's experiment with key, or
// appexperiments.ErrNotFound.
func (s *Store) ExperimentByKey(ctx context.Context, project workspace.ProjectID, key string) (experiments.Experiment, error) {
	e, err := scan(s.db(ctx).QueryRow(ctx, `SELECT `+columns+from+` WHERE e.project_id = $1 AND e.key = $2`,
		project.Bytes(), key))
	if errors.Is(err, pgx.ErrNoRows) {
		return e, appexperiments.ErrNotFound
	}
	if err != nil {
		return e, fmt.Errorf("reading an experiment: %w", err)
	}
	return e, nil
}

// Experiments returns up to limit experiments of project matching filter by
// key in byte order, those whose key is greater than after when it is not "".
func (s *Store) Experiments(ctx context.Context, project workspace.ProjectID, filter appexperiments.ExperimentFilter,
	now time.Time, after string, limit int) ([]experiments.Experiment, error) {
	where, args := filterSQL(project, filter, now)
	args = append(args, after, limit)
	rows, err := s.db(ctx).Query(ctx, `
		SELECT `+columns+from+`
		WHERE `+where+` AND ($14 = '' OR e.key COLLATE "C" > $14)
		ORDER BY e.key COLLATE "C"
		LIMIT $15`, args...)
	if err != nil {
		return nil, fmt.Errorf("listing experiments: %w", err)
	}
	defer rows.Close()
	out := []experiments.Experiment{}
	for rows.Next() {
		e, err := scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// ExperimentTags returns every tag an experiment of project carries,
// archived ones included, each once, in byte order, in one query.
func (s *Store) ExperimentTags(ctx context.Context, project workspace.ProjectID) ([]string, error) {
	rows, err := s.db(ctx).Query(ctx, `
		SELECT DISTINCT tag COLLATE "C" AS tag
		FROM experiments e, unnest(e.tags) AS tag
		WHERE e.project_id = $1
		ORDER BY 1`, project.Bytes())
	if err != nil {
		return nil, fmt.Errorf("listing experiment tags: %w", err)
	}
	tags, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, fmt.Errorf("listing experiment tags: %w", err)
	}
	return tags, nil
}

// CountExperiments returns how many experiments of project match filter at
// now, in one query.
func (s *Store) CountExperiments(ctx context.Context, project workspace.ProjectID, filter appexperiments.ExperimentFilter,
	now time.Time) (int, error) {
	where, args := filterSQL(project, filter, now)
	var n int
	if err := s.db(ctx).QueryRow(ctx, `SELECT count(*)`+from+` WHERE `+where, args...).Scan(&n); err != nil {
		return 0, fmt.Errorf("counting experiments: %w", err)
	}
	return n, nil
}

// servedIn is the containment a configuration c matches when one of its
// rules serves the experiment e, whether the flag is on or off.
const servedIn = `c.document @> jsonb_build_object('rules', jsonb_build_array(jsonb_build_object(
		    'serve', jsonb_build_object('kind', 'experiment', 'experiment', e.key))))`

// pastExpectedEnd holds for a running experiment e from the UTC day after
// its expected end, today being the date $11.
const pastExpectedEnd = `(e.status = 'running' AND e.expected_end_at < $11::date)`

// awaitingCodeRemoval holds for a stopped experiment e whose flag outlived
// the decision in some environment: its latest SDK evaluation there came
// after the stop, which says the flag outlived the decision, and an SDK
// reported evaluating it on one of the $12 days up to the date $11, which
// says it still does.
const awaitingCodeRemoval = `(e.status = 'stopped' AND EXISTS (
		      SELECT 1 FROM flag_last_evaluated l
		      WHERE l.flag_id = e.flag_id AND l.last_evaluated_at > e.stopped_at
		        AND EXISTS (SELECT 1 FROM evaluation_counts_daily c
		            WHERE c.flag_id = l.flag_id AND c.environment_id = l.environment_id AND c.source = 'sdk'
		              AND c.day > $11::date - $12::int AND c.day >= (e.stopped_at AT TIME ZONE 'UTC')::date)))`

// unacknowledgedAlert holds for an experiment e with an alert that is active
// and not acknowledged.
const unacknowledgedAlert = `EXISTS (SELECT 1 FROM experiment_alerts a
		      WHERE a.experiment_id = e.id AND a.cleared_at IS NULL AND a.acknowledged_at IS NULL)`

// likeEscaper makes text match itself in a LIKE pattern.
var likeEscaper = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

// filterSQL returns the condition on experiments e of project that filter
// selects at now, and its thirteen arguments.
func filterSQL(project workspace.ProjectID, filter appexperiments.ExperimentFilter, now time.Time) (string, []any) {
	statuses := make([]string, len(filter.Statuses))
	for i, st := range filter.Statuses {
		statuses[i] = string(st)
	}
	owners := make([][16]byte, len(filter.Owners))
	for i, o := range filter.Owners {
		owners[i] = o.Bytes()
	}
	return `e.project_id = $1
		  AND (coalesce(cardinality($2::text[]), 0) = 0 OR e.status = ANY ($2))
		  AND ($3 OR 'archived' = ANY ($2) OR e.status <> 'archived')
		  AND (coalesce(cardinality($4::text[]), 0) = 0 OR f.key = ANY ($4))
		  AND (coalesce(cardinality($5::uuid[]), 0) = 0 OR e.owner_id = ANY ($5))
		  AND (coalesce(cardinality($6::text[]), 0) = 0 OR e.tags && $6)
		  AND (NOT $7 OR ` + pastExpectedEnd + `)
		  AND (NOT $8 OR ` + awaitingCodeRemoval + `)
		  AND (coalesce(cardinality($9::text[]), 0) = 0 OR EXISTS (
		      SELECT 1 FROM flag_configurations c JOIN environments env ON env.id = c.environment_id
		      WHERE c.flag_id = e.flag_id AND env.key = ANY ($9) AND ` + servedIn + `))
		  AND (NOT $10 OR ` + pastExpectedEnd + ` OR ` + awaitingCodeRemoval + ` OR ` + unacknowledgedAlert + `)
		  AND ($13::text = '' OR e.key ILIKE '%' || $13 || '%' OR e.name ILIKE '%' || $13 || '%')`,
		[]any{project.Bytes(), statuses, filter.IncludeArchived, filter.Flags, owners, filter.Tags,
			filter.PastExpectedEnd, filter.AwaitingCodeRemoval, filter.Environments, filter.NeedsAttention,
			now.Format(time.DateOnly), appexperiments.AwaitingCodeRemovalDays, likeEscaper.Replace(filter.Text)}
}

// Holdings returns, for each of es that exists, the keys of the
// environments where a rule of its flag's configuration serves it, by the
// environments' order, and how many of its alerts are active and not
// acknowledged, in one query.
func (s *Store) Holdings(ctx context.Context, es []experiments.ExperimentID) (map[experiments.ExperimentID]appexperiments.Holding, error) {
	ids := make([][16]byte, len(es))
	for i, e := range es {
		ids[i] = e.Bytes()
	}
	rows, err := s.db(ctx).Query(ctx, `
		SELECT e.id,
		    coalesce((SELECT array_agg(env.key ORDER BY env.sort_order, env.key COLLATE "C")
		        FROM flag_configurations c JOIN environments env ON env.id = c.environment_id
		        WHERE c.flag_id = e.flag_id AND `+servedIn+`), '{}'),
		    (SELECT count(*) FROM experiment_alerts a
		        WHERE a.experiment_id = e.id AND a.cleared_at IS NULL AND a.acknowledged_at IS NULL)
		FROM experiments e
		WHERE e.id = ANY ($1)`, ids)
	if err != nil {
		return nil, fmt.Errorf("reading what holds experiments: %w", err)
	}
	defer rows.Close()
	out := make(map[experiments.ExperimentID]appexperiments.Holding, len(es))
	for rows.Next() {
		var (
			ek [16]byte
			h  appexperiments.Holding
		)
		if err := rows.Scan(&ek, &h.Environments, &h.ActiveAlerts); err != nil {
			return nil, fmt.Errorf("reading what holds experiments: %w", err)
		}
		out[id.FromBytes[experiments.Experiment](ek)] = h
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("reading what holds experiments: %w", err)
	}
	return out, nil
}

// ProjectExperiments returns every experiment of project, whatever its
// status, by key in byte order.
func (s *Store) ProjectExperiments(ctx context.Context, project workspace.ProjectID) ([]experiments.Experiment, error) {
	rows, err := s.db(ctx).Query(ctx, `SELECT `+columns+from+` WHERE e.project_id = $1 ORDER BY e.key COLLATE "C"`, project.Bytes())
	if err != nil {
		return nil, fmt.Errorf("listing the experiments of a project: %w", err)
	}
	defer rows.Close()
	out := []experiments.Experiment{}
	for rows.Next() {
		e, err := scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// UpdateExperiment stores the changed definition e, which keeps its key,
// project and creation.
func (s *Store) UpdateExperiment(ctx context.Context, e experiments.Experiment) error {
	docs := make([]weightDoc, len(e.Variations))
	for i, w := range e.Variations {
		docs[i] = weightDoc(w)
	}
	variations, err := json.Marshal(docs)
	if err != nil {
		return err
	}
	outcome, winner, note := decisionColumns(e.Decision)
	tag, err := s.db(ctx).Exec(ctx, `
		UPDATE experiments SET name = $2, hypothesis = $3, owner_id = $4, tags = $5, flag_id = $6, unit_type = $7,
		    variations = $8, traffic_allocation = $9, inclusion_salt = $10, variation_salt = $11, status = $12,
		    expected_end_at = $13, started_at = $14, stopped_at = $15, archived_at = $16, updated_at = $17, version = $18,
		    decision_outcome = $19, decision_winner = $20, decision_note = $21
		WHERE id = $1`,
		e.ID.Bytes(), e.Name, e.Hypothesis, e.Owner.Bytes(), e.Tags, e.Flag.Bytes(), e.UnitType, variations,
		e.TrafficAllocation, e.InclusionSalt, e.VariationSalt, string(e.Status), e.ExpectedEndAt, e.StartedAt,
		e.StoppedAt, e.ArchivedAt, e.UpdatedAt, e.Version, outcome, winner, note)
	if err != nil {
		return fmt.Errorf("updating an experiment: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return appexperiments.ErrNotFound
	}
	return nil
}

// DeferSaltChecks makes the database check that no two experiments of a
// project share a salt only when the unit of work ends, or when
// CheckSalts asks: until then one experiment may take a salt another is
// about to give up.
func (s *Store) DeferSaltChecks(ctx context.Context) error {
	_, err := s.db(ctx).Exec(ctx, `SET CONSTRAINTS experiments_inclusion_salt, experiments_variation_salt DEFERRED`)
	if err != nil {
		return fmt.Errorf("deferring the salt checks: %w", err)
	}
	return nil
}

// CheckSalts checks now that no two experiments of a project share a salt,
// and from then on at every write, so that a unit of work rolled back is
// checked as one committed would be.
func (s *Store) CheckSalts(ctx context.Context) error {
	_, err := s.db(ctx).Exec(ctx, `SET CONSTRAINTS experiments_inclusion_salt, experiments_variation_salt IMMEDIATE`)
	if err != nil {
		return fmt.Errorf("checking the salts of experiments: %w", err)
	}
	return nil
}

// DeleteExperiment deletes the experiment.
func (s *Store) DeleteExperiment(ctx context.Context, experiment experiments.ExperimentID) error {
	tag, err := s.db(ctx).Exec(ctx, `DELETE FROM experiments WHERE id = $1`, experiment.Bytes())
	if err != nil {
		return fmt.Errorf("deleting an experiment: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return appexperiments.ErrNotFound
	}
	return nil
}

// ExperimentCounts returns how many experiments of project are in each
// status; a status with none is absent.
func (s *Store) ExperimentCounts(ctx context.Context, project workspace.ProjectID) (map[experiments.Status]int, error) {
	rows, err := s.db(ctx).Query(ctx, `SELECT status, count(*) FROM experiments WHERE project_id = $1 GROUP BY status`,
		project.Bytes())
	if err != nil {
		return nil, fmt.Errorf("counting experiments: %w", err)
	}
	counts := map[experiments.Status]int{}
	var (
		status string
		n      int
	)
	if _, err := pgx.ForEachRow(rows, []any{&status, &n}, func() error {
		counts[experiments.Status(status)] = n
		return nil
	}); err != nil {
		return nil, fmt.Errorf("counting experiments: %w", err)
	}
	return counts, nil
}
