import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import type { CallRow } from "../grader/checks/types.js";
import type { Grade } from "../grader/grade.js";
import { adminDatabaseUrl, databaseUrl, migrationsDir } from "./paths.js";
import { redactDeep, redactText } from "./redact.js";
import type { RunRecord } from "./runner.js";

export type BatchRow = {
  id: string;
  started_at: Date;
  ended_at: Date | null;
  beerus_version: string;
  git_sha: string;
  kind: "run" | "oracle" | "noop";
  label: string;
  skill: boolean;
  skill_sha: string | null;
  cases_sha: string;
  trials: number;
  agents: string[];
  cases: string[];
};

export function databaseName(url: string): string {
  const name = new URL(url).pathname.replace(/^\//, "");
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`database name ${JSON.stringify(name)} is not a plain lower-case name`);
  return name;
}

export async function ensureDatabase(): Promise<void> {
  const target = databaseName(databaseUrl());
  const admin = new pg.Client({ connectionString: adminDatabaseUrl() });
  await admin.connect();
  try {
    const found = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [target]);
    if (found.rowCount === 0) await admin.query(`CREATE DATABASE ${target}`);
  } finally {
    await admin.end();
  }
}

export async function migrate(client: pg.Client): Promise<string[]> {
  const files = fs.readdirSync(migrationsDir).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();
  for (const f of files) await client.query(fs.readFileSync(path.join(migrationsDir, f), "utf8"));
  return files;
}

export async function connect(): Promise<pg.Client> {
  await ensureDatabase();
  const client = new pg.Client({ connectionString: databaseUrl() });
  await client.connect();
  await migrate(client);
  return client;
}

export async function insertBatch(db: pg.Client, b: BatchRow): Promise<void> {
  await db.query(
    "INSERT INTO batches (id, started_at, ended_at, beerus_version, git_sha, kind, label, skill, skill_sha, cases_sha, trials, agents, cases) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)",
    [b.id, b.started_at, b.ended_at, b.beerus_version, b.git_sha, b.kind, b.label, b.skill, b.skill_sha, b.cases_sha, b.trials, b.agents, b.cases],
  );
}

export async function endBatch(db: pg.Client, id: string): Promise<void> {
  await db.query("UPDATE batches SET ended_at = now() WHERE id = $1", [id]);
}

export function noNul<T>(value: T): T {
  if (typeof value === "string") return value.replaceAll("\u0000", "") as T;
  if (Array.isArray(value)) return value.map((v) => noNul(v)) as T;
  if (value !== null && typeof value === "object" && !(value instanceof Date)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [noNul(k), noNul(v)])) as T;
  return value;
}

export async function insertRun(db: pg.Client, raw: RunRecord): Promise<void> {
  const r = noNul(raw);
  await db.query(
    `INSERT INTO runs (id, batch_id, case_id, agent_id, model_id, agent_version, trial, skill, skill_loaded, agent_ms, started_at, ended_at, exit, turns_sent, tokens_in, tokens_out, final_message, bindings, collected)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)`,
    [r.id, r.batchId, r.caseId, r.agentId, r.modelId, r.agentVersion, r.trial, r.skill, r.skillLoaded, r.agentMs, r.startedAt, r.endedAt, r.exit, r.turnsSent, r.tokensIn, r.tokensOut, redactText(r.finalMessage, r.secrets), JSON.stringify(redactDeep(r.bindings, r.secrets)), JSON.stringify(redactDeep(r.collected, r.secrets))],
  );
  for (const c of r.calls) {
    await db.query("INSERT INTO calls (run_id, seq, turn, at, argv, exit_code, duration_ms, stdout, stderr) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [r.id, c.seq, c.turn, c.at, c.argv.map((a) => redactText(a, r.secrets)), c.exit_code, c.duration_ms, redactText(c.stdout, r.secrets), redactText(c.stderr, r.secrets)]);
  }
  for (const t of r.trace) {
    await db.query("INSERT INTO traces (run_id, seq, turn, type, body) VALUES ($1,$2,$3,$4,$5)", [r.id, t.seq, t.turn, t.type, JSON.stringify(redactDeep(t.body, r.secrets))]);
  }
}

export async function upsertGrade(db: pg.Client, runId: string, g: Grade): Promise<void> {
  await db.query(
    `INSERT INTO grades (run_id, pass, score, invalid, invalid_reason, wrong_calls, checks, graded_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,now())
     ON CONFLICT (run_id) DO UPDATE SET pass = $2, score = $3, invalid = $4, invalid_reason = $5, wrong_calls = $6, checks = $7, graded_at = now()`,
    [runId, g.pass, g.score, g.invalid, noNul(g.invalid_reason), g.wrong_calls, JSON.stringify(noNul(g.checks))],
  );
}

export async function loadCalls(db: pg.Client, runId: string): Promise<CallRow[]> {
  const res = await db.query("SELECT seq, turn, at, argv, exit_code, duration_ms, stdout, stderr FROM calls WHERE run_id = $1 ORDER BY seq", [runId]);
  return res.rows.map((r) => ({ ...r, at: new Date(r.at).toISOString() })) as CallRow[];
}
