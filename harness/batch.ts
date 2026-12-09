import path from "node:path";
import { execFileSync } from "node:child_process";
import dns from "node:dns/promises";
import type pg from "pg";
import type { Judge } from "../grader/answer.js";
import { verdictWord, type Grade } from "../grader/grade.js";
import { NoopAgent } from "./agents/oracle.js";
import type { Agent } from "./agents/types.js";
import type { Case } from "./cases.js";
import { endBatch, insertBatch, insertRun, upsertGrade } from "./db.js";
import { realBeerus, repoRoot, runsRoot, slot, type Slot } from "./paths.js";
import { treeHash } from "./hash.js";
import { executeCase, snapshotSkill, type RunRecord } from "./runner.js";
import { sleep } from "./proc.js";
import { Stack } from "./stack.js";

export type Kind = "run" | "oracle" | "noop";

export type BatchPlan = {
  kind: Kind;
  label: string;
  agents: Agent[];
  cases: Case[];
  trials: number;
  skill: boolean;
  workers: number;
};

export type Outcome = { runId: string; caseId: string; agentId: string; trial: number; grade: Grade; seconds: number };

export function batchId(kind: Kind, now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
  return `${stamp}-${kind}`;
}

function gitSha(): string {
  return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repoRoot, encoding: "utf8" }).trim();
}

function beerusVersion(): string {
  return execFileSync(realBeerus(), ["version"], { encoding: "utf8" }).trim().replace(/^beerus\s+/, "");
}

export function agentsFor(kind: Kind, cli: Agent[]): (Agent | "oracle")[] {
  if (kind === "oracle") return ["oracle"];
  if (kind === "noop") return [new NoopAgent()];
  return cli;
}

async function freshShared(s: Slot): Promise<Stack> {
  const stack = new Stack(s.sharedWorkspace, "shared", s, "shared");
  try {
    await stack.create();
    await stack.init();
    await stack.start();
    await stack.applyBase();
    return stack;
  } catch (err) {
    await stack.teardown().catch(() => undefined);
    throw err;
  }
}

function failedRecord(opts: { batchId: string; c: Case; agentId: string; trial: number; skill: boolean; message: string }): { record: RunRecord; grade: Grade } {
  const now = new Date();
  const record: RunRecord = {
    id: `${opts.batchId}__${opts.c.id}__${opts.agentId}__t${opts.trial}`,
    batchId: opts.batchId,
    caseId: opts.c.id,
    agentId: opts.agentId,
    modelId: "none",
    agentVersion: "none",
    trial: opts.trial,
    skill: opts.skill,
    skillLoaded: null,
    agentMs: 0,
    startedAt: now,
    endedAt: now,
    exit: "harness_error",
    turnsSent: 0,
    tokensIn: 0,
    tokensOut: 0,
    finalMessage: "",
    bindings: { caseId: opts.c.id, refs: {}, virtuals: {}, participants: [], receivers: [], bankCountBefore: 0 },
    collected: { expect: [], tests: [], must_not: [], messages: [], invalid_reason: null, oracle_error: null },
    calls: [],
    trace: [],
    notes: [opts.message],
    secrets: [],
  };
  const grade: Grade = { pass: false, score: 0, invalid: false, invalid_reason: null, ungraded: false, wrong_calls: 0, checks: [{ name: "harness", passed: false, evidence: opts.message }] };
  return { record, grade };
}

export async function runBatch(db: pg.Client, plan: BatchPlan, judge: Judge | undefined, log: (line: string) => void): Promise<{ id: string; outcomes: Outcome[] }> {
  await assertLocalhostNames();
  const id = batchId(plan.kind);
  const agents = agentsFor(plan.kind, plan.agents);
  const names = agents.map((a) => (typeof a === "string" ? a : a.id));
  const skillSource = plan.skill ? snapshotSkill(path.join(runsRoot, id, "skill")) : null;
  await insertBatch(db, { id, started_at: new Date(), ended_at: null, beerus_version: beerusVersion(), git_sha: gitSha(), kind: plan.kind, label: plan.label, skill: plan.skill, skill_sha: skillSource === null ? null : treeHash([skillSource]), cases_sha: treeHash(plan.cases.map((c) => c.dir)), trials: plan.trials, agents: names, cases: plan.cases.map((c) => c.id) });
  const outcomes: Outcome[] = [];
  let saving = Promise.resolve();

  const finish = (record: RunRecord, grade: Grade) => {
    saving = saving.then(() => save(db, record, grade, outcomes, log));
    return saving;
  };

  const attempt = async (c: Case, agent: Agent | "oracle", trial: number, s: Slot, stack: Stack | undefined) => {
    const agentId = typeof agent === "string" ? agent : agent.id;
    let done: { record: RunRecord; grade: Grade };
    try {
      done = await executeCase({ batchId: id, trial, skill: plan.skill, case: c, agent, sharedStack: stack, slot: s, skillSource }, judge);
    } catch (err) {
      done = failedRecord({ batchId: id, c, agentId, trial, skill: plan.skill, message: (err as Error).message });
    }
    await finish(done.record, done.grade);
  };

  const jobs = plan.cases.flatMap((c) => agents.flatMap((agent) => Array.from({ length: plan.trials }, (_v, i) => ({ c, agent, trial: i + 1 }))));
  jobs.sort((a, b) => Number(a.c.input.group === "fresh") - Number(b.c.input.group === "fresh"));

  const busy = new Set<number>();
  const take = async (): Promise<(typeof jobs)[number] | undefined> => {
    while (jobs.length > 0) {
      const i = jobs.findIndex((j) => casePorts(j.c).every((p) => !busy.has(p)));
      if (i >= 0) {
        const [job] = jobs.splice(i, 1);
        for (const p of casePorts(job!.c)) busy.add(p);
        return job;
      }
      await sleep(portWaitMs);
    }
    return undefined;
  };

  const worker = async (s: Slot) => {
    let stack: Stack | undefined;
    try {
      for (let job = await take(); job !== undefined; job = await take()) {
        try {
          await runJob(job);
        } finally {
          for (const p of casePorts(job.c)) busy.delete(p);
        }
      }
    } finally {
      await stack?.teardown();
    }

    async function runJob(job: (typeof jobs)[number]): Promise<void> {
      if (job.c.input.group === "fresh") {
        await attempt(job.c, job.agent, job.trial, s, undefined);
        return;
      }
      let ready: Stack;
      try {
        ready = await healthyShared(job.c);
      } catch (err) {
        const agentId = typeof job.agent === "string" ? job.agent : job.agent.id;
        const failed = failedRecord({ batchId: id, c: job.c, agentId, trial: job.trial, skill: plan.skill, message: `shared stack: ${(err as Error).message}` });
        await finish(failed.record, failed.grade);
        return;
      }
      await attempt(job.c, job.agent, job.trial, s, ready);
      const reason = await sharedNeedsRebuild(ready, job.c);
      if (reason !== undefined) {
        log(`  w${s.index}: rebuilding the shared stack: ${reason}`);
        stack = undefined;
        await ready.teardown();
      }
    }

    async function healthyShared(c: Case): Promise<Stack> {
      const sick = stack === undefined ? undefined : await stack.unhealthy().catch((err: Error) => err.message);
      if (stack !== undefined && sick === undefined) return stack;
      if (stack !== undefined) log(`  w${s.index}: rebuilding the shared stack before ${c.id}: ${sick}`);
      const old = stack;
      stack = undefined;
      await old?.teardown();
      stack = await freshShared(s);
      return stack;
    }
  };

  await Promise.all(Array.from({ length: Math.max(1, plan.workers) }, (_v, i) => worker(slot(i))));
  await saving;
  await endBatch(db, id);
  return { id, outcomes };
}

const portWaitMs = 500;

async function assertLocalhostNames(): Promise<void> {
  const missing: string[] = [];
  for (const name of ["connect.localhost", "bank-a.localhost", "bank-b.localhost"]) {
    const found = await dns.lookup(name).catch(() => undefined);
    if (found === undefined) missing.push(name);
  }
  if (missing.length > 0) throw new Error(`${missing.join(", ")} do not resolve, so beerus marks banks as repairing; add "127.0.0.1 ${missing.join(" ")}" to /etc/hosts`);
}

export function casePorts(c: Case): number[] {
  const text = JSON.stringify([c.input, c.fixture, c.gold]);
  const found = [...text.matchAll(/localhost:(\d{2,5})|"port":(\d{2,5})/g)].map((m) => Number(m[1] ?? m[2]));
  return [...new Set(found)].sort((a, b) => a - b);
}

async function save(db: pg.Client, record: RunRecord, grade: Grade, outcomes: Outcome[], log: (line: string) => void): Promise<void> {
  await db.query("BEGIN");
  try {
    await insertRun(db, record);
    await upsertGrade(db, record.id, grade);
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK");
    throw new Error(`store run ${record.id}: ${(err as Error).message}`);
  }
  const seconds = Math.round((record.endedAt.getTime() - record.startedAt.getTime()) / 1000);
  outcomes.push({ runId: record.id, caseId: record.caseId, agentId: record.agentId, trial: record.trial, grade, seconds });
  const failed = grade.checks.filter((c) => !c.passed).map((c) => `${c.name}: ${c.evidence}`);
  log(`${record.caseId} ${record.agentId} t${record.trial} ${verdictWord(grade)} ${seconds}s${record.skillLoaded === false ? " (skill not loaded)" : ""}${failed.length > 0 ? `\n    ${failed.join("\n    ")}` : ""}${record.notes.length > 0 ? `\n    notes: ${record.notes.join("; ")}` : ""}`);
}

async function sharedNeedsRebuild(stack: Stack, c: Case): Promise<string | undefined> {
  try {
    if (!(await stack.isRunning())) return "beerus stopped answering";
    if (c.fixture.bulk.length > 0) return "the case added bulk customers";
    await stack.tidy();
    const sick = await stack.unhealthy();
    if (sick !== undefined) return sick;
    return await stack.drifted();
  } catch (err) {
    return `tidy failed: ${(err as Error).message}`;
  }
}
