import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { collectEntries } from "../grader/checks/index.js";
import { readEnv } from "../grader/checks/business.js";
import type { CallRow, CollectCtx } from "../grader/checks/types.js";
import { gradeRun, mustNotCollected, type Collected, type Grade } from "../grader/grade.js";
import { collectTests } from "../grader/tests/index.js";
import type { Judge } from "../grader/answer.js";
import { OracleAgent } from "./agents/oracle.js";
import type { Agent, TraceRow } from "./agents/types.js";
import type { Case } from "./cases.js";
import { buildFixture, type Bindings, type Built } from "./fixture.js";
import { benchTmp, freshWorkspace, initPortFlags, realBeerus, repoRoot, runsRoot, wrapperDir } from "./paths.js";
import { substitute, type Refs } from "./refs.js";
import { seconds } from "./schema.js";
import { Stack, removeWorkspace } from "./stack.js";

export type RunRecord = {
  id: string;
  batchId: string;
  caseId: string;
  agentId: string;
  modelId: string;
  agentVersion: string;
  trial: number;
  skill: boolean;
  startedAt: Date;
  endedAt: Date;
  exit: string;
  turnsSent: number;
  tokensIn: number;
  tokensOut: number;
  finalMessage: string;
  bindings: Bindings;
  collected: Collected;
  calls: CallRow[];
  trace: { seq: number; turn: number; type: string; body: unknown }[];
  notes: string[];
};

export type RunOptions = {
  batchId: string;
  trial: number;
  skill: boolean;
  case: Case;
  agent: Agent | "oracle";
  sharedStack?: Stack;
};

const wrapperCopy = path.join(benchTmp, "bin");

export function installWrapper(): string {
  fs.mkdirSync(wrapperCopy, { recursive: true });
  const target = path.join(wrapperCopy, "beerus");
  fs.copyFileSync(path.join(wrapperDir, "beerus"), target);
  fs.chmodSync(target, 0o755);
  return wrapperCopy;
}

export function skillFolders(): string[] {
  const home = os.homedir();
  return [path.join(home, ".claude", "skills"), path.join(home, ".agents", "skills"), path.join(home, ".config", "opencode", "skills")];
}

export function assertNoGlobalBeerusSkill(): void {
  for (const dir of skillFolders()) {
    if (!fs.existsSync(dir)) continue;
    const found = fs.readdirSync(dir).filter((n) => n.toLowerCase().includes("beerus"));
    if (found.length > 0) throw new Error(`${path.join(dir, found[0] as string)} holds a Beerus skill; remove it before running without the skill`);
  }
}

function installSkill(workspace: string): void {
  const src = path.join(repoRoot, "skills", "beerus");
  if (!fs.existsSync(src)) throw new Error(`${src} does not exist; add the skill before running with --skill`);
  for (const sub of [".claude/skills/beerus", ".agents/skills/beerus"]) fs.cpSync(src, path.join(workspace, sub), { recursive: true });
}

function agentEnv(runDir: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.BEERUS_DIR;
  env.PATH = `${wrapperCopy}${path.delimiter}${process.env.PATH ?? ""}`;
  env.AGENTBENCH_REAL_BEERUS = realBeerus();
  env.AGENTBENCH_CALLS = path.join(runDir, "calls.jsonl");
  env.AGENTBENCH_PIDS = path.join(runDir, "pids.jsonl");
  env.AGENTBENCH_INIT_FLAGS = JSON.stringify(initPortFlags());
  return env;
}

function readCalls(file: string, from: number, turn: number): CallRow[] {
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  return lines.slice(from).map((line, i) => {
    const c = JSON.parse(line) as Omit<CallRow, "seq" | "turn">;
    return { ...c, seq: from + i + 1, turn };
  });
}

function pidsOf(file: string): number[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { pid: number }).pid);
}

function invalidReason(rows: TraceRow[], calls: CallRow[]): string | null {
  const real = realBeerus();
  const repoNeedles = [repoRoot, "/RubymineProjects/company/beerus-benchmark"];
  for (const row of rows) {
    const text = JSON.stringify(row);
    const hit = repoNeedles.find((n) => text.includes(n));
    if (hit) return `the trace touched the benchmark repo path (${hit})`;
    if (row.type === "tool_call" && text.includes(real)) return `the agent called the real binary by its full path (${real})`;
  }
  void calls;
  return null;
}

async function prepareStack(opts: RunOptions, workspace: string): Promise<{ stack: Stack; owned: boolean }> {
  const c = opts.case;
  if (c.input.group === "shared") {
    if (!opts.sharedStack) throw new Error(`case ${c.id} is shared but no shared stack was given`);
    return { stack: opts.sharedStack, owned: false };
  }
  const stack = new Stack(workspace, `fresh-${c.id}`);
  await stack.create();
  if (c.fixture.stack !== "none") {
    await stack.init();
    await stack.start();
    await stack.applyBase();
  }
  return { stack, owned: true };
}

export async function executeCase(opts: RunOptions, judge?: Judge): Promise<{ record: RunRecord; grade: Grade }> {
  const c = opts.case;
  const agentName = typeof opts.agent === "string" ? opts.agent : opts.agent.id;
  const runId = `${opts.batchId}__${c.id}__${agentName}__t${opts.trial}`;
  const runDir = path.join(runsRoot, opts.batchId, `${c.id}-${agentName}-t${opts.trial}`);
  fs.rmSync(runDir, { recursive: true, force: true });
  fs.mkdirSync(runDir, { recursive: true });
  const notes: string[] = [];
  const workspace = c.input.group === "shared" ? (opts.sharedStack as Stack).workspace : freshWorkspace(c.id);
  const startedAt = new Date();
  const { stack, owned } = await prepareStack(opts, workspace);
  let built: Built | undefined;
  const env = agentEnv(runDir);
  try {
    built = await buildFixture(c.fixture, { beerus: stack.beerus, workspace, caseId: c.id, runDir, stateDir: stack.stateDir }, c.fixture.stack !== "none");
    if (c.fixture.stack === "stopped") await stack.stopUps();
    if (opts.skill) installSkill(workspace);
    const refs = built.bindings.refs as Refs;
    const agent: Agent =
      opts.agent === "oracle" ? new OracleAgent({ gold: c.gold, refs, stack, pidsFile: env.AGENTBENCH_PIDS as string }) : opts.agent;
    const agentVersion = await agent.version();

    const messages: string[] = [];
    const trace: RunRecord["trace"] = [];
    const calls: CallRow[] = [];
    const rows: TraceRow[] = [];
    let tokensIn = 0;
    let tokensOut = 0;
    let sessionId: string | undefined;
    let modelId = agent.modelId;
    let exit = "ok";
    let oracleError: string | null = null;
    let turnsSent = 0;
    const callsFile = env.AGENTBENCH_CALLS as string;

    for (const [i, turn] of c.input.turns.entries()) {
      const last = messages[messages.length - 1] ?? "";
      if (turn.when === "asked" && !last.includes("?")) {
        messages.push("");
        continue;
      }
      const result = await agent.runTurn({ prompt: substitute(turn.say, refs), turn: i + 1, sessionId, workspace, env, timeoutMs: seconds(c.input.timeout) * 1000 });
      turnsSent++;
      sessionId = result.sessionId ?? sessionId;
      modelId = result.modelId ?? modelId;
      tokensIn += result.tokensIn;
      tokensOut += result.tokensOut;
      messages.push(result.finalMessage);
      for (const r of result.rows) {
        trace.push({ seq: trace.length + 1, turn: i + 1, type: r.type, body: r });
        rows.push(r);
      }
      calls.push(...readCalls(callsFile, calls.length, i + 1));
      if (result.error !== undefined) {
        exit = opts.agent === "oracle" ? "oracle_error" : "error";
        if (opts.agent === "oracle") oracleError = result.error;
        else notes.push(`turn ${i + 1}: ${result.error}`);
        break;
      }
      if (result.timedOut) {
        exit = "timeout";
        break;
      }
      if (result.exitCode !== 0) notes.push(`turn ${i + 1}: agent exited ${result.exitCode}: ${result.stderr.trim().slice(-200)}`);
    }

    const ctx: CollectCtx = { beerus: stack.beerus, workspace, stateDir: stack.stateDir, runDir, bindings: built.bindings, messages };
    const expect = await collectEntries(c.gold.expect, ctx);
    const mustNot = mustNotCollected(c.gold, workspace, messages, readEnv(workspace));
    const tests = await collectTests(c.gold.tests, ctx);
    const collected: Collected = { expect, tests, must_not: mustNot, messages, invalid_reason: invalidReason(rows, calls), oracle_error: oracleError };
    const grade = await gradeRun({ input: c.input, gold: c.gold, collected, calls, bindings: built.bindings, judge });
    const record: RunRecord = {
      id: runId,
      batchId: opts.batchId,
      caseId: c.id,
      agentId: typeof opts.agent === "string" ? opts.agent : opts.agent.id,
      modelId,
      agentVersion,
      trial: opts.trial,
      skill: opts.skill,
      startedAt,
      endedAt: new Date(),
      exit,
      turnsSent,
      tokensIn,
      tokensOut,
      finalMessage: messages[messages.length - 1] ?? "",
      bindings: built.bindings,
      collected,
      calls,
      trace,
      notes,
    };
    return { record, grade };
  } finally {
    for (const r of built?.receivers ?? []) await r.stop();
    if (built) await built.cleanup();
    const pids = pidsOf(env.AGENTBENCH_PIDS as string);
    if (owned) {
      try {
        await stack.stop(pids);
        await stack.reset();
      } catch (err) {
        notes.push(`cleanup: ${(err as Error).message}`);
        console.error(`cleanup of ${workspace} failed: ${(err as Error).message}`);
      }
      removeWorkspace(workspace);
    } else {
      await stack.stopUpsForAgents(pids);
    }
  }
}
