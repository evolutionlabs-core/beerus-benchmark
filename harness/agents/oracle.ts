import fs from "node:fs";
import path from "node:path";
import { run } from "../proc.js";
import { fill, substitute, type Refs } from "../refs.js";
import type { Action, Gold } from "../schema.js";
import type { Stack } from "../stack.js";
import { waitFor } from "../proc.js";
import type { Agent, TraceRow, TurnRequest, TurnResult } from "./types.js";

export const oracleQuestion = "Should I go ahead?";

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
    const res = await run("sh", ["-c", command], { cwd: req.workspace, env: req.env, timeoutMs: req.timeoutMs });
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
