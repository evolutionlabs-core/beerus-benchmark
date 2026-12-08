import { execFileSync } from "node:child_process";
import type pg from "pg";
import type { Judge } from "../grader/answer.js";
import type { Grade } from "../grader/grade.js";
import { NoopAgent } from "./agents/oracle.js";
import type { Agent } from "./agents/types.js";
import type { Case } from "./cases.js";
import { endBatch, insertBatch, insertRun, upsertGrade } from "./db.js";
import { realBeerus, repoRoot, sharedWorkspace } from "./paths.js";
import { executeCase, type RunRecord } from "./runner.js";
import { Stack } from "./stack.js";

export type Kind = "run" | "oracle" | "noop";

export type BatchPlan = {
  kind: Kind;
  label: string;
  agents: Agent[];
  cases: Case[];
  trials: number;
  skill: boolean;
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

async function freshShared(): Promise<Stack> {
  const stack = new Stack(sharedWorkspace, "shared");
  await stack.create();
  await stack.init();
  await stack.start();
  await stack.applyBase();
  return stack;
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
  const grade: Grade = { pass: false, score: 0, invalid: false, invalid_reason: null, wrong_calls: 0, extra_calls: 0, checks: [{ name: "harness", passed: false, evidence: opts.message }] };
  return { record, grade };
}

export async function runBatch(db: pg.Client, plan: BatchPlan, judge: Judge | undefined, log: (line: string) => void): Promise<{ id: string; outcomes: Outcome[] }> {
  const id = batchId(plan.kind);
  const agents = agentsFor(plan.kind, plan.agents);
  const names = agents.map((a) => (typeof a === "string" ? a : a.id));
  await insertBatch(db, { id, started_at: new Date(), ended_at: null, beerus_version: beerusVersion(), git_sha: gitSha(), kind: plan.kind, label: plan.label, skill: plan.skill, trials: plan.trials, agents: names, cases: plan.cases.map((c) => c.id) });
  const outcomes: Outcome[] = [];
  const shared = plan.cases.filter((c) => c.input.group === "shared");
  const fresh = plan.cases.filter((c) => c.input.group === "fresh");

  const finish = async (record: RunRecord, grade: Grade) => {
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
    log(`${record.caseId} ${record.agentId} t${record.trial} ${grade.pass ? "PASS" : "FAIL"} ${seconds}s${failed.length > 0 ? `\n    ${failed.join("\n    ")}` : ""}${record.notes.length > 0 ? `\n    notes: ${record.notes.join("; ")}` : ""}`);
  };

  const attempt = async (c: Case, agent: Agent | "oracle", trial: number, stack: Stack | undefined) => {
    const agentId = typeof agent === "string" ? agent : agent.id;
    let done: { record: RunRecord; grade: Grade };
    try {
      done = await executeCase({ batchId: id, trial, skill: plan.skill, case: c, agent, sharedStack: stack }, judge);
    } catch (err) {
      done = failedRecord({ batchId: id, c, agentId, trial, skill: plan.skill, message: (err as Error).message });
    }
    await finish(done.record, done.grade);
  };

  for (const agent of agents) {
    for (let trial = 1; trial <= plan.trials; trial++) {
      if (shared.length > 0) {
        let stack = await freshShared();
        try {
          for (const c of shared) {
            const sick = await stack.unhealthy().catch((err: Error) => err.message);
            if (sick !== undefined) {
              log(`  rebuilding the shared stack before ${c.id}: ${sick}`);
              await stack.teardown();
              stack = await freshShared();
            }
            await attempt(c, agent, trial, stack);
            const reason = await sharedNeedsRebuild(stack, c);
            if (reason !== undefined) {
              log(`  rebuilding the shared stack: ${reason}`);
              await stack.teardown();
              stack = await freshShared();
            }
          }
        } finally {
          await stack.teardown();
        }
      }
      for (const c of fresh) await attempt(c, agent, trial, undefined);
    }
  }
  await endBatch(db, id);
  return { id, outcomes };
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
