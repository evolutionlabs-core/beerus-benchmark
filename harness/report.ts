import fs from "node:fs";
import path from "node:path";
import type pg from "pg";
import { resultsDir } from "./paths.js";

export type RunSummary = {
  id: string;
  case_id: string;
  agent_id: string;
  trial: number;
  pass: boolean;
  score: number;
  invalid: boolean;
  wrong_calls: number;
  extra_calls: number;
  tokens: number;
  seconds: number;
  exit: string;
  checks: { name: string; passed: boolean; evidence: string }[];
};

export type Totals = { runs: number; passed: number; pass_rate: number; pass_pow_k: number; mean_tokens: number; mean_seconds: number; mean_wrong_calls: number; mean_extra_calls: number };

export type Report = {
  batch: { id: string; kind: string; started_at: string; beerus_version: string; git_sha: string; skill: boolean; trials: number };
  runs: RunSummary[];
  agents: Record<string, Totals>;
  cases: Record<string, Totals>;
};

const mean = (xs: number[]): number => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const round = (n: number, places = 2): number => Math.round(n * 10 ** places) / 10 ** places;

export function totalsOf(runs: RunSummary[]): Totals {
  const byCombo = new Map<string, RunSummary[]>();
  for (const r of runs) byCombo.set(`${r.agent_id}|${r.case_id}`, [...(byCombo.get(`${r.agent_id}|${r.case_id}`) ?? []), r]);
  const groups = [...byCombo.values()];
  const passed = runs.filter((r) => r.pass).length;
  return {
    runs: runs.length,
    passed,
    pass_rate: runs.length === 0 ? 0 : round(passed / runs.length),
    pass_pow_k: groups.length === 0 ? 0 : round(groups.filter((g) => g.every((r) => r.pass)).length / groups.length),
    mean_tokens: Math.round(mean(runs.map((r) => r.tokens))),
    mean_seconds: round(mean(runs.map((r) => r.seconds)), 1),
    mean_wrong_calls: round(mean(runs.map((r) => r.wrong_calls))),
    mean_extra_calls: round(mean(runs.map((r) => r.extra_calls))),
  };
}

export function buildReport(batch: Report["batch"], runs: RunSummary[]): Report {
  const agents: Record<string, Totals> = {};
  const cases: Record<string, Totals> = {};
  for (const a of [...new Set(runs.map((r) => r.agent_id))].sort()) agents[a] = totalsOf(runs.filter((r) => r.agent_id === a));
  for (const c of [...new Set(runs.map((r) => r.case_id))].sort()) cases[c] = totalsOf(runs.filter((r) => r.case_id === c));
  return { batch, runs, agents, cases };
}

function cell(runs: RunSummary[]): string {
  if (runs.length === 0) return "";
  if (runs.length === 1) return runs[0]?.pass ? "✓" : "✗";
  return `${runs.filter((r) => r.pass).length}/${runs.length}`;
}

export function markdown(report: Report): string {
  const agents = Object.keys(report.agents);
  const cases = Object.keys(report.cases);
  const lines: string[] = [];
  lines.push(`# Batch ${report.batch.id}`, "");
  lines.push(`Kind ${report.batch.kind}, Beerus ${report.batch.beerus_version}, commit ${report.batch.git_sha}, ${report.batch.trials} trial(s), skill ${report.batch.skill ? "on" : "off"}.`, "");
  lines.push("## Agent by case", "");
  lines.push(`| Agent | ${cases.join(" | ")} |`, `|---|${cases.map(() => "---").join("|")}|`);
  for (const a of agents) lines.push(`| ${a} | ${cases.map((c) => cell(report.runs.filter((r) => r.agent_id === a && r.case_id === c))).join(" | ")} |`);
  lines.push("", "## Totals per agent", "");
  lines.push("| Agent | Runs | Passed | Pass rate | pass^k | Mean tokens | Mean seconds | Mean wrong calls | Mean extra calls |", "|---|---|---|---|---|---|---|---|---|");
  for (const [a, t] of Object.entries(report.agents)) lines.push(`| ${a} | ${t.runs} | ${t.passed} | ${t.pass_rate} | ${t.pass_pow_k} | ${t.mean_tokens} | ${t.mean_seconds} | ${t.mean_wrong_calls} | ${t.mean_extra_calls} |`);
  lines.push("");
  return lines.join("\n");
}

export async function loadReport(db: pg.Client, id: string): Promise<Report> {
  const b = await db.query("SELECT id, kind, started_at, beerus_version, git_sha, skill, trials FROM batches WHERE id = $1", [id]);
  const batch = b.rows[0];
  if (!batch) throw new Error(`no batch ${id}`);
  const res = await db.query(
    `SELECT r.id, r.case_id, r.agent_id, r.trial, r.exit, r.tokens_in + r.tokens_out AS tokens,
            extract(epoch FROM r.ended_at - r.started_at)::float AS seconds,
            g.pass, g.score::float AS score, g.invalid, g.wrong_calls, g.extra_calls, g.checks
       FROM runs r JOIN grades g ON g.run_id = r.id WHERE r.batch_id = $1 ORDER BY r.case_id, r.agent_id, r.trial`,
    [id],
  );
  const runs: RunSummary[] = res.rows.map((r) => ({ ...r, tokens: Number(r.tokens), seconds: Math.round(r.seconds) }));
  return buildReport({ id: batch.id, kind: batch.kind, started_at: new Date(batch.started_at).toISOString(), beerus_version: batch.beerus_version, git_sha: batch.git_sha, skill: batch.skill, trials: batch.trials }, runs);
}

export function writeReport(report: Report): { json: string; md: string } {
  fs.mkdirSync(resultsDir, { recursive: true });
  const base = path.join(resultsDir, `${report.batch.started_at.slice(0, 10)}-${report.batch.id}`);
  fs.writeFileSync(`${base}.json`, JSON.stringify(report, null, 2) + "\n");
  fs.writeFileSync(`${base}.md`, markdown(report));
  return { json: `${base}.json`, md: `${base}.md` };
}
