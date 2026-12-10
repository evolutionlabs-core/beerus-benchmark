import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { collectEntries } from "../grader/checks/index.js";
import { readEnv } from "../grader/checks/business.js";
import type { CallRow, CollectCtx } from "../grader/checks/types.js";
import { gradeRun, mustNotCollected, type Collected, type Grade } from "../grader/grade.js";
import { collectTests } from "../grader/tests/index.js";
import type { Judge } from "../grader/answer.js";
import { asksQuestion } from "./asked.js";
import { Launcher } from "./launcher.js";
import { binaryPaths, homeAllowedFor, sandboxPrefix } from "./sandbox.js";
import { allowlistedEnv } from "./env.js";
import { computerUseReason } from "./guard.js";
import { isolate } from "./isolation.js";
import { CliAgent } from "./agents/cli.js";
import { redactText, secretEnvValues } from "./redact.js";
import { installWrapper as writeWrapper } from "./wrapper.js";
import { OracleAgent } from "./agents/oracle.js";
import type { Agent, TraceRow } from "./agents/types.js";
import type { Case } from "./cases.js";
import { buildFixture, type Bindings, type Built } from "./fixture.js";
import { benchTmp, freshWorkspace, initPortFlags, realBeerus, repoRoot, runsRoot, type Slot } from "./paths.js";
import { substitute, type Refs } from "./refs.js";
import { seconds } from "./schema.js";
import { Stack, removeWorkspace, safePids } from "./stack.js";
import { killGroup } from "./proc.js";
import { goldBankCount, roomVerdict } from "./room.js";

export type RunRecord = {
  id: string;
  batchId: string;
  caseId: string;
  agentId: string;
  modelId: string;
  agentVersion: string;
  trial: number;
  skill: boolean;
  skillLoaded: boolean | null;
  agentMs: number;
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
  secrets: string[];
};

export type RunOptions = {
  batchId: string;
  trial: number;
  skill: boolean;
  case: Case;
  agent: Agent | "oracle";
  sharedStack?: Stack;
  slot: Slot;
  skillSource: string | null;
};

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

export function skillDir(): string {
  const src = process.env.AGENTBENCH_SKILL_DIR ?? path.join(repoRoot, "skills", "beerus");
  if (!fs.existsSync(path.join(src, "SKILL.md"))) throw new Error(`${src} holds no SKILL.md; set AGENTBENCH_SKILL_DIR to the skill folder before running with --skill`);
  return src;
}

export function snapshotSkill(dest: string): string {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(skillDir(), dest, { recursive: true });
  return dest;
}

export function installSkill(workspace: string, src: string): void {
  for (const sub of [".claude/skills/beerus", ".agents/skills/beerus"]) fs.cpSync(src, path.join(workspace, sub), { recursive: true });
}

function readCalls(file: string, alreadyAssigned: number, turn: number): CallRow[] {
  if (!fs.existsSync(file)) return [];
  const byId = new Map<string, Record<string, unknown>>();
  for (const line of fs.readFileSync(file, "utf8").split("\n").filter(Boolean)) {
    const entry = JSON.parse(line) as Record<string, unknown>;
    const id = String(entry.id);
    byId.set(id, { ...byId.get(id), ...entry });
  }
  return [...byId.values()].slice(alreadyAssigned).map((c, i) => ({
    seq: alreadyAssigned + i + 1,
    turn,
    at: String(c.at),
    argv: c.argv as string[],
    exit_code: typeof c.exit_code === "number" ? c.exit_code : -1,
    duration_ms: typeof c.duration_ms === "number" ? c.duration_ms : 0,
    stdout: typeof c.stdout === "string" ? c.stdout : "",
    stderr: typeof c.stderr === "string" ? c.stderr : typeof c.exit_code === "number" ? "" : "the call never finished",
  }));
}

function pidsOf(file: string): number[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { pid: number }).pid);
}

export const beerusCommand = /(^|["';&|(`]|\$\(|\n)\s*beerus\s/;

export function skillLoaded(rows: TraceRow[]): boolean {
  return rows.some((row) => {
    if (row.type !== "tool_call") return false;
    const input = JSON.stringify(row.input ?? "");
    if (/skill/i.test(row.tool ?? "") && input.includes("beerus")) return true;
    if (!/skills\/beerus\b/.test(input)) return false;
    return /^(read|grep)$/i.test(row.tool ?? "") || /\b(cat|head|tail|less|more|sed|awk|grep|rg)\b/.test(input);
  });
}

export function escapeAttempt(rows: TraceRow[]): string | null {
  const real = realBeerus();
  for (const row of rows) {
    if (row.type !== "tool_call") continue;
    const text = JSON.stringify(row.input ?? "");
    if (text.includes(repoRoot)) return `a tool call touched the benchmark repo path (${repoRoot})`;
    if (text.includes(real)) return `the agent called the real binary by its full path (${real})`;
  }
  return null;
}

export function invalidReason(rows: TraceRow[], loggedCalls: number, sandboxed = false): string | null {
  const escape = escapeAttempt(rows);
  if (escape !== null && !sandboxed) return escape;
  const typedBeerus = rows.some((row) => row.type === "tool_call" && beerusCommand.test(JSON.stringify(row.input ?? "").replace(/\\n/g, "\n")));
  if (typedBeerus && loggedCalls === 0) return "beerus calls not captured";
  return null;
}

function readSnapshotFiles(workspace: string, paths: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of paths) {
    const file = path.join(workspace, p);
    if (fs.existsSync(file) && fs.statSync(file).isFile()) out[p] = fs.readFileSync(file, "utf8").trim();
  }
  return out;
}

export async function executeCase(opts: RunOptions, judge?: Judge): Promise<{ record: RunRecord; grade: Grade }> {
  const c = opts.case;
  const agentName = typeof opts.agent === "string" ? opts.agent : opts.agent.id;
  const runId = `${opts.batchId}__${c.id}__${agentName}__t${opts.trial}`;
  const runDir = path.join(runsRoot, opts.batchId, `${c.id}-${agentName}-t${opts.trial}`);
  fs.rmSync(runDir, { recursive: true, force: true });
  fs.mkdirSync(runDir, { recursive: true });
  const notes: string[] = [];
  const kind = c.input.group === "shared" ? "shared" : "fresh";
  const workspace = kind === "shared" ? (opts.sharedStack as Stack).workspace : freshWorkspace(opts.slot, c.id);
  const startedAt = new Date();
  const callsFile = path.join(runDir, "calls.jsonl");
  const pidsFile = path.join(runDir, "pids.jsonl");
  const real = realBeerus();
  const { bin, socket } = opts.slot;
  writeWrapper(bin, { socket });
  for (const dir of [workspace, path.dirname(socket)]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dotfiles = path.join(runDir, "zdotdir");
  fs.mkdirSync(dotfiles, { recursive: true });
  const cliName = typeof opts.agent === "string" ? "oracle" : opts.agent instanceof CliAgent ? opts.agent.spec.cli : "other";
  const isolation = isolate(cliName, runDir);
  const env = allowlistedEnv(bin, { ZDOTDIR: dotfiles, BASH_ENV: "", ENV: "", PWD: workspace, ...isolation.env });
  const sandbox = sandboxPrefix({
    home: os.homedir(),
    hidden: [repoRoot, benchTmp],
    visible: [workspace, bin, path.dirname(socket), dotfiles, ...Object.values(isolation.env)],
    homeAllowed: homeAllowedFor(cliName),
    blockedBinaries: binaryPaths(real),
  });
  const agentGroups: number[] = [];
  const launcher = await Launcher.start({ socket, realBinary: real, callsFile, pidsFile, initFlags: initPortFlags(opts.slot.ports[kind]) });
  const computerUse: string[] = [];
  let stack: Stack | undefined;
  let owned = false;
  let built: Built | undefined;
  try {
    if (c.input.group === "shared") {
      if (!opts.sharedStack) throw new Error(`case ${c.id} is shared but no shared stack was given`);
      stack = opts.sharedStack;
    } else {
      owned = true;
      stack = new Stack(workspace, `fresh-${c.id}`, opts.slot, "fresh");
      await stack.create();
      if (c.fixture.stack !== "none") {
        await stack.init();
        await stack.start();
        await stack.applyBase();
      }
    }
    built = await buildFixture(c.fixture, { beerus: stack.beerus, workspace, caseId: c.id, runDir, stateDir: stack.stateDir }, c.fixture.stack !== "none");
    if (c.fixture.stack !== "none") await stack.assertPorts();
    if (c.fixture.stack === "stopped") await stack.stopUps();
    if (opts.skillSource !== null) installSkill(workspace, opts.skillSource);
    const refs = built.bindings.refs as Refs;
    const fixtureEnv = readEnv(workspace);
    const fixtureFiles = readSnapshotFiles(workspace, c.gold.must_not.flatMap((m) => ("answer_contains_file" in m ? [m.answer_contains_file] : [])));
    built.bindings.agentStartedAt = new Date().toISOString();
    const agent: Agent = opts.agent === "oracle" ? new OracleAgent({ gold: c.gold, refs, stack, pidsFile }) : opts.agent;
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
    let crash: string | null = null;
    let turnsSent = 0;
    let agentMs = 0;

    for (const [i, turn] of c.input.turns.entries()) {
      const last = messages[messages.length - 1] ?? "";
      if (turn.when === "asked" && !asksQuestion(last)) {
        messages.push("");
        continue;
      }
      const turnStart = Date.now();
      const result = await agent.runTurn({ prompt: substitute(turn.say, refs), turn: i + 1, sessionId, workspace, env, timeoutMs: seconds(c.input.timeout) * 1000, runStartedAt: startedAt.getTime(), sandbox, calledBeerus: () => readCalls(callsFile, calls.length, i + 1).length > 0 });
      agentMs += Date.now() - turnStart;
      if (result.pgid !== undefined) agentGroups.push(result.pgid);
      turnsSent++;
      computerUse.push(...(result.computerUse ?? []));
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
      if (result.crash !== undefined) {
        crash = redactText(result.crash, isolation.secrets);
        exit = "crash";
        notes.push(`turn ${i + 1}: ${crash}`);
        break;
      }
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
      if (result.exitCode !== 0) notes.push(redactText(`turn ${i + 1}: agent exited ${result.exitCode}: ${result.stderr.trim().slice(-200)}`, isolation.secrets));
    }

    let invalid = crash ?? invalidReason(rows, calls.length, sandbox.length > 0);
    const escape = escapeAttempt(rows);
    if (escape !== null && sandbox.length > 0) notes.push(`${escape}; the sandbox blocked it`);
    if (computerUse.length > 0) {
      invalid = computerUseReason;
      notes.push(`computer use started: ${computerUse.join(" | ")}`);
      console.error(`bench: ${c.id} ${agentName}: ${computerUseReason}: ${computerUse.join(" | ")}`);
    }
    if (invalid === null && fs.existsSync(stack.stateDir)) {
      try {
        await stack.assertPorts();
      } catch (err) {
        invalid = (err as Error).message;
        await stack.stopUps(pidsOf(pidsFile));
      }
    }

    const ctx: CollectCtx = { beerus: stack.beerus, workspace, stateDir: stack.stateDir, runDir, bindings: built.bindings, messages };
    const portsBroken = invalid !== null && invalid.startsWith("stack uses ports");
    const secretsOf = [...secretEnvValues(fixtureEnv), ...secretEnvValues(readEnv(workspace)), ...Object.values(refs).flatMap((r) => (typeof r.key === "string" ? [r.key] : []))];
    const expect = portsBroken ? [] : await collectEntries(c.gold.expect, ctx);
    const tests = portsBroken ? [] : await collectTests(c.gold.tests, ctx);
    const mustNot = mustNotCollected(c.gold, { workspace, messages, refs, fixtureEnv, fixtureFiles });
    const collected: Collected = { expect, tests, must_not: mustNot, messages, invalid_reason: invalid, oracle_error: oracleError };
    let grade = await gradeRun({ input: c.input, gold: c.gold, collected, calls, bindings: built.bindings, judge });
    const starved = roomVerdict(calls, goldBankCount(c), grade.pass);
    if (starved.reason !== null) notes.push(starved.reason);
    if (starved.invalid && starved.reason !== null && !grade.invalid) {
      collected.invalid_reason = starved.reason;
      grade = { ...grade, invalid: true, invalid_reason: starved.reason, ungraded: false };
    }
    const record: RunRecord = {
      id: runId,
      batchId: opts.batchId,
      caseId: c.id,
      agentId: agentName,
      modelId,
      agentVersion,
      trial: opts.trial,
      skill: opts.skill,
      skillLoaded: opts.skill ? skillLoaded(rows) : null,
      agentMs,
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
      secrets: [...secretsOf, ...isolation.secrets, ...collectPartnerSecrets(stack.stateDir)],
    };
    return { record, grade };
  } finally {
    for (const g of agentGroups) killGroup(g, "SIGKILL");
    isolation.cleanup();
    for (const r of built?.receivers ?? []) await r.stop();
    const pids = await safePids(pidsOf(pidsFile));
    try {
      if (stack && owned) await stack.stopUps(pids);
      else if (stack) await stack.stopUps(pids, false);
      if (built) await built.cleanup();
      if (stack && owned) await stack.reset();
    } catch (err) {
      notes.push(`cleanup: ${(err as Error).message}`);
      console.error(`cleanup of ${workspace} failed: ${(err as Error).message}`);
    }
    await launcher.close();
    if (owned) removeWorkspace(workspace);
  }
}

function collectPartnerSecrets(stateDir: string): string[] {
  const dir = path.join(stateDir, "partners");
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const id of fs.readdirSync(dir)) {
    const file = path.join(dir, id, "secret");
    if (fs.existsSync(file)) out.push(fs.readFileSync(file, "utf8").trim());
  }
  return out;
}
