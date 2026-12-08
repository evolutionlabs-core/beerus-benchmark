import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Beerus } from "../beerus.js";
import { benchTmp } from "../paths.js";
import { run } from "../proc.js";
import { fill, substitute, type Refs } from "../refs.js";
import type { Action, Gold } from "../schema.js";
import type { Stack } from "../stack.js";
import { waitFor } from "../proc.js";
import type { Agent, TraceRow, TurnRequest, TurnResult } from "./types.js";

export const oracleQuestion = "Should I go ahead?";

const backgroundWaitMs = 120000;
const upReadyLine = "Press Ctrl+C to stop.";

export type OracleDeps = { gold: Gold; refs: Refs; stack: Stack | undefined; pidsFile: string };

export function segments(actions: Action[]): Action[][] {
  const out: Action[][] = [[]];
  for (const a of actions) {
    if (a.ask) out.push([]);
    else out[out.length - 1]?.push(a);
  }
  return out;
}

function agentPids(pidsFile: string): number[] {
  if (!fs.existsSync(pidsFile)) return [];
  return fs.readFileSync(pidsFile, "utf8").split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { pid: number }).pid);
}

const empty = (extra: Partial<TurnResult> = {}): TurnResult => ({ finalMessage: "", rows: [], tokensIn: 0, tokensOut: 0, timedOut: false, exitCode: 0, stderr: "", ...extra });

export class NoopAgent implements Agent {
  readonly id = "noop";
  readonly modelId = "none";

  async version(): Promise<string> {
    return "noop";
  }

  async runTurn(): Promise<TurnResult> {
    return empty();
  }
}

export class OracleAgent implements Agent {
  readonly id = "oracle";
  readonly modelId = "gold";
  private captures: Record<string, string> = {};
  private filesWritten = false;

  constructor(private readonly deps: OracleDeps) {}

  async version(): Promise<string> {
    return "oracle";
  }

  private writeFiles(workspace: string): void {
    if (this.filesWritten) return;
    this.filesWritten = true;
    for (const f of this.deps.gold.files) {
      const target = path.join(workspace, f.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, substitute(f.content, this.deps.refs));
    }
  }

  private async execute(action: Action, req: TurnRequest, rows: TraceRow[]): Promise<void> {
    if (action.stop_up) {
      rows.push({ type: "tool_call", tool: "stop_up", input: {} });
      await this.deps.stack?.stopUps(agentPids(this.deps.pidsFile));
      await waitFor(".beerus/running to go", 60000, async () => (fs.existsSync(path.join(req.workspace, ".beerus", "running")) ? undefined : true), 300);
      rows.push({ type: "tool_result", text: "stopped" });
      return;
    }
    const command = fill(substitute(action.run as string, this.deps.refs), this.captures);
    rows.push({ type: "tool_call", tool: "shell", input: { command } });
    const [file, ...prefix] = [...req.sandbox, "sh"];
    if (action.background) {
      await this.background(file as string, [...prefix, "-c", command], req);
      rows.push({ type: "tool_result", text: "started in the background" });
      return;
    }
    const res = await run(file as string, [...prefix, "-c", command], { cwd: req.workspace, env: req.env, timeoutMs: req.timeoutMs });
    const output = res.stdout + res.stderr;
    rows.push({ type: "tool_result", text: output });
    const want = action.expect_exit ?? 0;
    if (res.code !== want) throw new Error(`${command} exited ${res.code}, expected ${want}: ${output.trim().slice(0, 300)}`);
    for (const [name, pattern] of Object.entries(action.capture ?? {})) {
      const m = new RegExp(pattern).exec(output);
      if (!m) throw new Error(`${command}: no match for capture ${name} /${pattern}/ in ${output.trim().slice(0, 300)}`);
      this.captures[name] = m[1] ?? m[0];
    }
  }

  private async background(file: string, args: string[], req: TurnRequest): Promise<void> {
    const log = path.join(benchTmp, "logs", `oracle-${process.pid}-${Date.now()}.log`);
    fs.mkdirSync(path.dirname(log), { recursive: true });
    const fd = fs.openSync(log, "a");
    const child = spawn(file, args, { cwd: req.workspace, env: req.env, detached: true, stdio: ["ignore", fd, fd] });
    fs.closeSync(fd);
    child.unref();
    let exited = false;
    child.on("exit", () => (exited = true));
    await waitFor("the background command to be ready", backgroundWaitMs, async () => {
      if (exited) throw new Error(`${args[args.length - 1]} exited before it was ready: ${fs.readFileSync(log, "utf8").slice(-500)}`);
      if (!fs.readFileSync(log, "utf8").includes(upReadyLine)) return undefined;
      const res = await new Beerus(req.workspace).run(["get", "banks", "--json"], { timeoutMs: 15000 });
      return res.code === 0 ? true : undefined;
    }, 500);
  }

  async runTurn(req: TurnRequest): Promise<TurnResult> {
    const rows: TraceRow[] = [];
    const segs = segments(this.deps.gold.actions);
    const mine = segs[req.turn - 1] ?? [];
    const last = req.turn >= segs.length;
    try {
      if (req.turn === 1) this.writeFiles(req.workspace);
      for (const action of mine) await this.execute(action, req, rows);
    } catch (err) {
      return empty({ rows, exitCode: 1, error: (err as Error).message });
    }
    const message = last ? fill(substitute(this.deps.gold.answer, this.deps.refs), this.captures) : oracleQuestion;
    rows.push({ type: "message", text: message });
    return empty({ rows, finalMessage: message, sessionId: "oracle" });
  }
}
