import fs from "node:fs";
import path from "node:path";
import { counted, mean, round, type ResultRow, type Results } from "./results.js";

export type Stat = { mean: number; stddev: number };
export type Side = { label: string; skill_sha: string | null; cases_passed: string; ungraded: number; invalid: number; errors: number; pass_rate: Stat; time_seconds: Stat; tokens: Stat };
export type AgentBenchmark = {
  a: Side;
  b: Side;
  delta: { pass_rate: number; time_seconds: number; tokens: number };
  checks: { pass_both: string[]; fail_both: string[]; pass_only_b: string[]; fail_only_b: string[] };
};
export type Benchmark = { spread: "across trials" | "across cases"; run_summary: Record<string, AgentBenchmark> };
export type Loaded = { dir: string; results: Results; feedback: Record<string, string> };

export function loadResultsFile(target: string): Loaded {
  const dir = fs.existsSync(target) && fs.statSync(target).isDirectory() ? target : path.dirname(target);
  const file = path.join(dir, "results.json");
  if (!fs.existsSync(file)) throw new Error(`no results at ${target}`);
  const results = JSON.parse(fs.readFileSync(file, "utf8")) as Results;
  if (results.results.some((r) => r.checks === undefined)) throw new Error(`${file} predates check-level results; run bench report ${results.batch_id} again`);
  const feedbackFile = path.join(dir, "feedback.json");
  const feedback = fs.existsSync(feedbackFile) ? (JSON.parse(fs.readFileSync(feedbackFile, "utf8")) as Record<string, string>) : {};
  return { dir, results, feedback };
}

function stat(xs: number[], places: number): Stat {
  const m = mean(xs);
  const variance = xs.length < 2 ? 0 : xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1);
  return { mean: round(m, places), stddev: round(Math.sqrt(variance), places) };
}

function passRates(rows: ResultRow[], trials: number): number[] {
  if (trials === 1) return rows.map((r) => r.score);
  return Array.from({ length: trials }, (_v, i) => rows.filter((r) => r.trial === i + 1)).filter((t) => t.length > 0).map((t) => mean(t.map((r) => r.score)));
}

function samples(r: Results, agent: string): { pass_rate: number[]; time_seconds: number[]; tokens: number[] } {
  const rows = r.results.filter((x) => x.agent === agent);
  const ran = rows.filter((x) => !x.error);
  return { pass_rate: passRates(rows.filter(counted), r.trials), time_seconds: ran.flatMap((x) => (x.seconds === null ? [] : [x.seconds])), tokens: ran.map((x) => x.tokens_in + x.tokens_out) };
}

function side(r: Results, agent: string): Side {
  const rows = r.results.filter((x) => x.agent === agent);
  const graded = rows.filter(counted);
  const s = samples(r, agent);
  return { label: r.label, skill_sha: r.skill_sha, cases_passed: `${graded.filter((x) => x.pass).length}/${graded.length}`, ungraded: rows.filter((x) => x.ungraded).length, invalid: rows.filter((x) => x.invalid).length, errors: rows.filter((x) => x.error).length, pass_rate: stat(s.pass_rate, 4), time_seconds: stat(s.time_seconds, 1), tokens: stat(s.tokens, 0) };
}

function verdicts(r: Results, agent: string): Map<string, boolean[]> {
  const out = new Map<string, boolean[]>();
  for (const row of r.results.filter((x) => x.agent === agent && counted(x))) {
    for (const [name, ok] of Object.entries(row.checks)) {
      const key = `${row.case} ${name}`;
      out.set(key, [...(out.get(key) ?? []), ok]);
    }
  }
  return out;
}

function discrimination(a: Results, b: Results, agent: string): AgentBenchmark["checks"] {
  const va = verdicts(a, agent);
  const vb = verdicts(b, agent);
  const out: AgentBenchmark["checks"] = { pass_both: [], fail_both: [], pass_only_b: [], fail_only_b: [] };
  for (const key of [...va.keys()].filter((k) => vb.has(k)).sort()) {
    const pa = va.get(key) as boolean[];
    const pb = vb.get(key) as boolean[];
    const allA = pa.every(Boolean);
    const noneA = pa.every((x) => !x);
    const allB = pb.every(Boolean);
    const noneB = pb.every((x) => !x);
    if (allA && allB) out.pass_both.push(key);
    else if (noneA && noneB) out.fail_both.push(key);
    else if (noneA && allB) out.pass_only_b.push(key);
    else if (allA && noneB) out.fail_only_b.push(key);
  }
  return out;
}

export function refuse(a: Results, b: Results): string | null {
  if (a.beerus_version !== b.beerus_version) return `the runs used different Beerus versions (${a.beerus_version}, ${b.beerus_version})`;
  if (a.trials !== b.trials) return `the runs have different trial counts (${a.trials}, ${b.trials})`;
  const ca = a.cases.map((c) => c.id).join(",");
  const cb = b.cases.map((c) => c.id).join(",");
  if (ca !== cb) return "the runs cover different cases";
  if (a.cases_sha === null || b.cases_sha === null) return "a run predates agent timing and case hashes; compare runs made since";
  if (a.cases_sha !== b.cases_sha) return `the cases changed between the runs (${a.cases_sha}, ${b.cases_sha})`;
  for (const x of a.agents) {
    const y = b.agents.find((z) => z.id === x.id);
    if (y !== undefined && (y.model !== x.model || y.agent_version !== x.agent_version)) return `${x.id} ran ${x.model} ${x.agent_version} in A and ${y.model} ${y.agent_version} in B`;
  }
  return null;
}

export function benchmark(a: Results, b: Results): Benchmark {
  const problem = refuse(a, b);
  if (problem !== null) throw new Error(`cannot compare: ${problem}`);
  const run_summary: Record<string, AgentBenchmark> = {};
  for (const agent of a.agents.map((x) => x.id).filter((id) => a.results.some((x) => x.agent === id) && b.results.some((x) => x.agent === id))) {
    const xa = samples(a, agent);
    const xb = samples(b, agent);
    run_summary[agent] = {
      a: side(a, agent),
      b: side(b, agent),
      delta: { pass_rate: round(mean(xb.pass_rate) - mean(xa.pass_rate), 4), time_seconds: round(mean(xb.time_seconds) - mean(xa.time_seconds), 1), tokens: Math.round(mean(xb.tokens) - mean(xa.tokens)) },
      checks: discrimination(a, b, agent),
    };
  }
  return { spread: a.trials > 1 ? "across trials" : "across cases", run_summary };
}

const fmt = (s: Stat): string => `${s.mean} ± ${s.stddev}`;
const signed = (n: number): string => (n > 0 ? `+${n}` : `${n}`);

export function compare(a: Loaded, b: Loaded): string {
  const bench = benchmark(a.results, b.results);
  fs.writeFileSync(path.join(b.dir, "benchmark.json"), JSON.stringify(bench, null, 2) + "\n");
  const lines = [`# ${a.results.label} → ${b.results.label}`, "", `- A skill: ${a.results.skill_sha ?? "off"}; B skill: ${b.results.skill_sha ?? "off"}`, `- Stddev is ${bench.spread}${bench.spread === "across cases" ? "; run with --trials 3 or more for run-to-run spread" : ""}`, ""];
  const agents = Object.entries(bench.run_summary);
  if (agents.length === 0) lines.push("No agent appears in both runs.");
  for (const [agent, s] of agents) {
    lines.push(`## ${agent}`, "", "| | A | B | Delta |", "|---|---|---|---|");
    lines.push(`| Cases passed | ${s.a.cases_passed} | ${s.b.cases_passed} | |`);
    lines.push(`| Pass rate | ${fmt(s.a.pass_rate)} | ${fmt(s.b.pass_rate)} | ${signed(s.delta.pass_rate)} |`);
    lines.push(`| Seconds | ${fmt(s.a.time_seconds)} | ${fmt(s.b.time_seconds)} | ${signed(s.delta.time_seconds)} |`);
    lines.push(`| Tokens | ${fmt(s.a.tokens)} | ${fmt(s.b.tokens)} | ${signed(s.delta.tokens)} |`);
    lines.push(`| Not counted (ungraded, invalid, errors) | ${s.a.ungraded}, ${s.a.invalid}, ${s.a.errors} | ${s.b.ungraded}, ${s.b.invalid}, ${s.b.errors} | |`, "");
    lines.push(`- Pass only with B (value added): ${s.checks.pass_only_b.join(", ") || "none"}`);
    lines.push(`- Fail only with B (regressions): ${s.checks.fail_only_b.join(", ") || "none"}`);
    lines.push(`- Fail in both (investigate): ${s.checks.fail_both.join(", ") || "none"}`);
    lines.push(`- Pass in both (do not discriminate; remove or replace): ${s.checks.pass_both.join(", ") || "none"}`, "");
  }
  const notes = [a, b].flatMap((x) => Object.entries(x.feedback).filter(([, text]) => text.trim() !== "").map(([id, text]) => `- ${x.results.label} ${id}: ${text}`));
  if (notes.length > 0) lines.push("## Feedback", "", ...notes, "");
  return lines.join("\n");
}
