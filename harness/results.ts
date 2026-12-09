import type pg from "pg";
import { loadAgentSpecs } from "./agents/index.js";
import type { Case } from "./cases.js";

export type AgentInfo = { id: string; cli: string; model: string; agent_version: string };
export type CaseInfo = { id: string; title: string; feature: string; split: "train" | "holdout" };
export type ResultRow = {
  agent: string;
  case: string;
  trial: number;
  pass: boolean;
  score: number;
  error: boolean;
  invalid: boolean;
  invalid_reason: string | null;
  ungraded: boolean;
  skill_loaded: boolean | null;
  seconds: number | null;
  tokens_in: number;
  tokens_out: number;
  wrong_calls: number;
  checks: Record<string, boolean>;
};
export type SplitTotal = { passed: number; total: number };
export type AgentTotals = {
  agent: string;
  passed: number;
  total: number;
  pass_rate: number;
  ungraded: number;
  invalid: number;
  errors: number;
  skill_loaded: number;
  skill_runs: number;
  by_split: Record<string, SplitTotal>;
  mean_seconds: number;
  mean_tokens: number;
  wrong_calls: number;
};
export type Results = {
  batch_id: string;
  label: string;
  kind: string;
  started_at: string;
  ended_at: string | null;
  beerus_version: string;
  benchmark_git_sha: string;
  skill: boolean;
  skill_sha: string | null;
  cases_sha: string | null;
  trials: number;
  agents: AgentInfo[];
  cases: CaseInfo[];
  results: ResultRow[];
  totals: AgentTotals[];
};

export const mean = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
export const round = (n: number, places: number): number => Math.round(n * 10 ** places) / 10 ** places;

export const counted = (r: ResultRow): boolean => !r.error && !r.invalid && !r.ungraded;

export function totalsFor(agent: string, rows: ResultRow[], cases: CaseInfo[]): AgentTotals {
  const all = rows.filter((r) => r.agent === agent);
  const mine = all.filter(counted);
  const ran = all.filter((r) => !r.error);
  const splitOf = new Map(cases.map((c) => [c.id, c.split]));
  const bySplit: Record<string, SplitTotal> = {};
  for (const r of mine) {
    const split = splitOf.get(r.case) ?? "unknown";
    const entry = bySplit[split] ?? { passed: 0, total: 0 };
    entry.total++;
    if (r.pass) entry.passed++;
    bySplit[split] = entry;
  }
  const passed = mine.filter((r) => r.pass).length;
  return {
    agent,
    passed,
    total: mine.length,
    pass_rate: mine.length === 0 ? 0 : round(passed / mine.length, 4),
    ungraded: all.filter((r) => r.ungraded).length,
    invalid: all.filter((r) => r.invalid).length,
    errors: all.filter((r) => r.error).length,
    skill_loaded: all.filter((r) => r.skill_loaded === true).length,
    skill_runs: all.filter((r) => r.skill_loaded !== null).length,
    by_split: bySplit,
    mean_seconds: round(mean(ran.flatMap((r) => (r.seconds === null ? [] : [r.seconds]))), 1),
    mean_tokens: Math.round(mean(ran.map((r) => r.tokens_in + r.tokens_out))),
    wrong_calls: all.reduce((a, r) => a + r.wrong_calls, 0),
  };
}

export function buildResults(head: Omit<Results, "totals">): Results {
  return { ...head, totals: head.agents.map((a) => totalsFor(a.id, head.results, head.cases)) };
}

export async function loadResults(db: pg.Client, id: string, cases: Case[], agentsFile: string): Promise<Results> {
  const b = await db.query("SELECT id, label, kind, started_at, ended_at, beerus_version, git_sha, skill, skill_sha, cases_sha, trials, agents FROM batches WHERE id = $1", [id]);
  const batch = b.rows[0];
  if (!batch) throw new Error(`no batch ${id}`);
  const res = await db.query(
    `SELECT r.case_id, r.agent_id, r.trial, r.skill_loaded, r.model_id, r.agent_version, r.tokens_in::float AS tokens_in, r.tokens_out::float AS tokens_out,
            (r.agent_ms / 1000.0)::float AS seconds, r.exit,
            g.pass, g.score::float AS score, g.invalid, g.invalid_reason, g.wrong_calls, g.checks
       FROM runs r JOIN grades g ON g.run_id = r.id WHERE r.batch_id = $1 ORDER BY r.agent_id, r.case_id, r.trial`,
    [id],
  );
  const specs = loadAgentSpecs(agentsFile);
  const agentIds: string[] = batch.agents;
  const agents: AgentInfo[] = agentIds.map((agentId) => {
    const row = res.rows.find((r) => r.agent_id === agentId);
    const spec = specs.find((s) => s.id === agentId);
    return { id: agentId, cli: spec?.cli ?? "unknown", model: spec?.model ?? row?.model_id ?? "unknown", agent_version: row?.agent_version ?? "unknown" };
  });
  const wanted = new Set<string>(res.rows.map((r) => r.case_id));
  const caseInfo: CaseInfo[] = cases.filter((c) => wanted.has(c.id)).map((c) => ({ id: c.id, title: c.input.title, feature: c.input.feature, split: c.input.split }));
  const results: ResultRow[] = res.rows.map((r) => ({
    agent: r.agent_id,
    case: r.case_id,
    trial: r.trial,
    pass: r.pass,
    score: round(r.score, 4),
    error: r.exit === "harness_error",
    invalid: r.invalid,
    invalid_reason: r.invalid_reason,
    ungraded: !r.invalid && (r.checks as { unknown?: boolean }[]).some((c) => c.unknown === true),
    skill_loaded: r.skill_loaded ?? null,
    seconds: r.seconds === null ? null : Math.round(r.seconds),
    tokens_in: r.tokens_in,
    tokens_out: r.tokens_out,
    wrong_calls: r.wrong_calls,
    checks: Object.fromEntries((r.checks as { name: string; passed: boolean }[]).map((c) => [c.name, c.passed])),
  }));
  return buildResults({
    batch_id: batch.id,
    label: batch.label,
    kind: batch.kind,
    started_at: new Date(batch.started_at).toISOString(),
    ended_at: batch.ended_at === null ? null : new Date(batch.ended_at).toISOString(),
    beerus_version: batch.beerus_version,
    benchmark_git_sha: batch.git_sha,
    skill: batch.skill,
    skill_sha: batch.skill_sha,
    cases_sha: batch.cases_sha,
    trials: batch.trials,
    agents,
    cases: caseInfo,
    results,
  });
}
