import type pg from "pg";
import { loadAgentSpecs } from "./agents/index.js";
import type { Case } from "./cases.js";

export const resultsSchema = 2;

export type AgentInfo = { id: string; cli: string; model: string; agent_version: string };
export type CaseInfo = { id: string; title: string; feature: string; split?: "train" | "holdout" };
export type ResultRow = {
  agent: string;
  case: string;
  trial: number;
  pass: boolean;
  score: number;
  invalid: boolean;
  invalid_reason: string | null;
  ungraded: boolean;
  skill_loaded: boolean | null;
  seconds: number;
  tokens_in: number;
  tokens_out: number;
  wrong_calls: number;
  extra_calls: number;
  failed_checks: string[];
};
export type FeatureTotal = { passed: number; total: number };
export type AgentTotals = {
  agent: string;
  passed: number;
  total: number;
  pass_rate: number;
  ungraded: number;
  skill_loaded: number;
  skill_runs: number;
  by_split: Record<string, FeatureTotal>;
  by_feature: Record<string, FeatureTotal>;
  mean_seconds: number;
  mean_tokens: number;
  wrong_calls: number;
};
export type Results = {
  schema: number;
  batch_id: string;
  label: string;
  kind: string;
  started_at: string;
  ended_at: string | null;
  beerus_version: string;
  benchmark_git_sha: string;
  skill: boolean;
  trials: number;
  agents: AgentInfo[];
  cases: CaseInfo[];
  results: ResultRow[];
  totals: AgentTotals[];
};

const mean = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const round = (n: number, places: number): number => Math.round(n * 10 ** places) / 10 ** places;

export function totalsFor(agent: string, rows: ResultRow[], cases: CaseInfo[]): AgentTotals {
  const all = rows.filter((r) => r.agent === agent);
  const mine = all.filter((r) => !r.ungraded);
  const featureOf = new Map(cases.map((c) => [c.id, c.feature]));
  const byFeature: Record<string, FeatureTotal> = {};
  for (const r of mine) {
    const feature = featureOf.get(r.case) ?? "unknown";
    const entry = byFeature[feature] ?? { passed: 0, total: 0 };
    entry.total++;
    if (r.pass) entry.passed++;
    byFeature[feature] = entry;
  }
  const splitOf = new Map(cases.map((c) => [c.id, c.split ?? "unsplit"]));
  const bySplit: Record<string, FeatureTotal> = {};
  for (const r of mine) {
    const split = splitOf.get(r.case) ?? "unsplit";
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
    ungraded: all.length - mine.length,
    skill_loaded: all.filter((r) => r.skill_loaded === true).length,
    skill_runs: all.filter((r) => r.skill_loaded !== null).length,
    by_split: bySplit,
    by_feature: byFeature,
    mean_seconds: round(mean(all.map((r) => r.seconds)), 1),
    mean_tokens: Math.round(mean(all.map((r) => r.tokens_in + r.tokens_out))),
    wrong_calls: all.reduce((a, r) => a + r.wrong_calls, 0),
  };
}

export function buildResults(head: Omit<Results, "totals" | "schema">): Results {
  return { schema: resultsSchema, ...head, totals: head.agents.map((a) => totalsFor(a.id, head.results, head.cases)) };
}

export function failedLabels(checks: { name: string; passed: boolean }[], invalidReason: string | null): string[] {
  const labels = checks.filter((c) => !c.passed).map((c) => c.name);
  if (invalidReason !== null) labels.push(`invalid: ${invalidReason}`);
  return labels;
}

export async function loadResults(db: pg.Client, id: string, cases: Case[], agentsFile: string): Promise<Results> {
  const b = await db.query("SELECT id, label, kind, started_at, ended_at, beerus_version, git_sha, skill, trials, agents FROM batches WHERE id = $1", [id]);
  const batch = b.rows[0];
  if (!batch) throw new Error(`no batch ${id}`);
  const res = await db.query(
    `SELECT r.case_id, r.agent_id, r.trial, r.skill_loaded, r.model_id, r.agent_version, r.tokens_in::float AS tokens_in, r.tokens_out::float AS tokens_out,
            extract(epoch FROM r.ended_at - r.started_at)::float AS seconds,
            g.pass, g.score::float AS score, g.invalid, g.invalid_reason, g.wrong_calls, g.extra_calls, g.checks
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
    invalid: r.invalid,
    invalid_reason: r.invalid_reason,
    ungraded: !r.invalid && (r.checks as { unknown?: boolean }[]).some((c) => c.unknown === true),
    skill_loaded: r.skill_loaded ?? null,
    seconds: Math.round(r.seconds),
    tokens_in: r.tokens_in,
    tokens_out: r.tokens_out,
    wrong_calls: r.wrong_calls,
    extra_calls: r.extra_calls,
    failed_checks: failedLabels(r.checks, r.invalid_reason),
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
    trials: batch.trials,
    agents,
    cases: caseInfo,
    results,
  });
}
