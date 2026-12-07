CREATE TABLE IF NOT EXISTS batches (
  id text PRIMARY KEY,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  beerus_version text NOT NULL,
  git_sha text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('run', 'oracle', 'noop')),
  skill boolean NOT NULL,
  trials integer NOT NULL,
  agents text[] NOT NULL,
  cases text[] NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id text PRIMARY KEY,
  batch_id text NOT NULL REFERENCES batches (id),
  case_id text NOT NULL,
  agent_id text NOT NULL,
  model_id text NOT NULL,
  agent_version text NOT NULL,
  trial integer NOT NULL,
  skill boolean NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz NOT NULL,
  exit text NOT NULL,
  turns_sent integer NOT NULL,
  tokens_in bigint NOT NULL,
  tokens_out bigint NOT NULL,
  final_message text NOT NULL,
  bindings jsonb NOT NULL,
  collected jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS grades (
  run_id text PRIMARY KEY REFERENCES runs (id),
  pass boolean NOT NULL,
  score numeric NOT NULL,
  invalid boolean NOT NULL,
  invalid_reason text,
  wrong_calls integer NOT NULL,
  extra_calls integer NOT NULL,
  checks jsonb NOT NULL,
  graded_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS calls (
  run_id text NOT NULL REFERENCES runs (id),
  seq integer NOT NULL,
  turn integer NOT NULL,
  at timestamptz NOT NULL,
  argv text[] NOT NULL,
  exit_code integer NOT NULL,
  duration_ms integer NOT NULL,
  stdout text NOT NULL,
  stderr text NOT NULL,
  PRIMARY KEY (run_id, seq)
);

CREATE TABLE IF NOT EXISTS traces (
  run_id text NOT NULL REFERENCES runs (id),
  seq integer NOT NULL,
  turn integer NOT NULL,
  type text NOT NULL,
  body jsonb NOT NULL,
  PRIMARY KEY (run_id, seq)
);

CREATE INDEX IF NOT EXISTS runs_batch_idx ON runs (batch_id);
