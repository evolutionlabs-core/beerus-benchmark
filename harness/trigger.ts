import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { CliAgent } from "./agents/cli.js";
import type { TraceRow } from "./agents/types.js";
import { allowlistedEnv } from "./env.js";
import { treeHash } from "./hash.js";
import { isolate } from "./isolation.js";
import { benchTmp, repoRoot } from "./paths.js";
import { beerusCommand, installSkill, snapshotSkill, skillLoaded } from "./runner.js";
import { homeAllowedFor, sandboxPrefix } from "./sandbox.js";

export const queriesFile = path.join(repoRoot, "triggers", "queries.json");
const projectDir = path.join(repoRoot, "triggers", "workspace");
const runTimeoutMs = 90000;
const threshold = 0.5;

const querySchema = z.array(z.object({ query: z.string().min(1), should_trigger: z.boolean(), split: z.enum(["train", "validation"]) }).strict());
export type Query = z.infer<typeof querySchema>[number];
export type QueryResult = Query & { agent: string; triggers: number; runs: number; trigger_rate: number; passed: boolean };
export type SplitTotal = { passed: number; total: number };
export type TriggerReport = { skill_sha: string; description: string; runs: number; queries: QueryResult[]; pass_rate: Record<string, Record<string, SplitTotal>> };

export function loadQueries(file = queriesFile): Query[] {
  return querySchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
}

const wrote = /^(write|edit|multiedit|apply_patch|patch)$/i;

export function decided(rows: TraceRow[]): boolean {
  return skillLoaded(rows) || rows.some((r) => r.type === "tool_call" && (wrote.test(r.tool ?? "") || beerusCommand.test(JSON.stringify(r.input ?? "").replace(/\\n/g, "\n"))));
}

async function once(agent: CliAgent, query: string, dir: string, skill: string): Promise<boolean> {
  const workspace = path.join(dir, "workspace");
  const bin = path.join(dir, "bin");
  fs.cpSync(projectDir, workspace, { recursive: true });
  fs.mkdirSync(path.join(workspace, ".beerus"), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "beerus"), "#!/bin/sh\necho 'beerus: not running' >&2\nexit 1\n", { mode: 0o755 });
  installSkill(workspace, skill);
  const isolation = isolate(agent.spec.cli, dir);
  try {
    const sandbox = sandboxPrefix({ home: os.homedir(), hidden: [repoRoot, benchTmp], visible: [workspace, bin, ...Object.values(isolation.env)], homeAllowed: homeAllowedFor(agent.spec.cli), blockedBinaries: [] });
    const result = await agent.runTurn({ prompt: query, turn: 1, workspace, env: allowlistedEnv(bin, { PWD: workspace, ...isolation.env }), timeoutMs: runTimeoutMs, sandbox, stopWhen: decided });
    return skillLoaded(result.rows);
  } finally {
    isolation.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function summarise(results: QueryResult[]): Record<string, Record<string, SplitTotal>> {
  const out: Record<string, Record<string, SplitTotal>> = {};
  for (const r of results) {
    const entry = ((out[r.agent] ??= {})[r.split] ??= { passed: 0, total: 0 });
    entry.total++;
    if (r.passed) entry.passed++;
  }
  return out;
}

export async function runTriggers(agents: CliAgent[], queries: Query[], runs: number, workers: number, log: (line: string) => void): Promise<TriggerReport> {
  fs.mkdirSync(benchTmp, { recursive: true });
  const skill = snapshotSkill(fs.mkdtempSync(path.join(benchTmp, "trigger-skill-")));
  const description = /^description:\s*(.*)$/m.exec(fs.readFileSync(path.join(skill, "SKILL.md"), "utf8"))?.[1] ?? "";
  const jobs = agents.flatMap((agent) => queries.flatMap((q, qi) => Array.from({ length: runs }, (_v, run) => ({ agent, q, qi, run }))));
  const hits = new Map<string, number>();
  let next = 0;
  const worker = async () => {
    for (let job = jobs[next++]; job !== undefined; job = jobs[next++]) {
      const dir = fs.mkdtempSync(path.join(benchTmp, "trigger-"));
      const hit = await once(job.agent, job.q.query, dir, skill);
      const key = `${job.agent.id} ${job.qi}`;
      hits.set(key, (hits.get(key) ?? 0) + (hit ? 1 : 0));
      log(`${job.agent.id} q${job.qi + 1} r${job.run + 1}: ${hit ? "triggered" : "not triggered"}`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, workers) }, worker));
  const results = agents.flatMap((agent) =>
    queries.map((q, qi) => {
      const triggers = hits.get(`${agent.id} ${qi}`) ?? 0;
      const rate = triggers / runs;
      return { ...q, agent: agent.id, triggers, runs, trigger_rate: Math.round(rate * 100) / 100, passed: q.should_trigger ? rate > threshold : rate < threshold };
    }),
  );
  const skill_sha = treeHash([skill]);
  fs.rmSync(skill, { recursive: true, force: true });
  return { skill_sha, description, runs, queries: results, pass_rate: summarise(results) };
}

export function triggerText(r: TriggerReport): string {
  const lines = [`Skill ${r.skill_sha}, description ${r.description.length}/1024 characters, ${r.runs} runs per query`, ""];
  const count = (t: SplitTotal | undefined): string => `${t?.passed ?? 0}/${t?.total ?? 0}`;
  for (const [agent, splits] of Object.entries(r.pass_rate)) lines.push(`${agent}: train ${count(splits.train)}, validation ${count(splits.validation)}`);
  lines.push("", "Failed queries:");
  const failed = r.queries.filter((q) => !q.passed);
  if (failed.length === 0) lines.push("  none");
  for (const q of failed) lines.push(`  ${q.agent} [${q.split}] ${q.should_trigger ? "should trigger" : "should not trigger"}, rate ${q.trigger_rate}: ${q.query}`);
  return lines.join("\n");
}
