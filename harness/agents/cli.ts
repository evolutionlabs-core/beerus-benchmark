import { spawn } from "node:child_process";
import { jsonLines } from "./types.js";
import { processTable, sightings } from "../guard.js";
import { killGroup, run } from "../proc.js";
import { parsers } from "./parsers.js";
import type { Agent, AgentSpec, TurnRequest, TurnResult } from "./types.js";

function fill(template: string[], values: Record<string, string>): string[] {
  return template.map((t) => t.replace(/\{(prompt|session)\}/g, (_m, k: string) => {
    const v = values[k];
    if (v === undefined) throw new Error(`the command needs {${k}} but none is set`);
    return v;
  }));
}

const drainMs = 2000;
export const crashWindowMs = 10000;

export function stdoutError(stdout: string): string {
  for (const e of jsonLines(stdout.split("\n"))) {
    if (e.type !== "error") continue;
    const message = e.error?.message ?? e.error?.type;
    if (typeof message === "string") return `${typeof e.error?.type === "string" ? `${e.error.type}: ` : ""}${message}`;
  }
  return "";
}

export function crashLine(result: Pick<TurnResult, "stderr" | "exitCode">): string {
  const first = result.stderr.split("\n").map((l) => l.trim()).find((l) => l !== "");
  return first ?? `exit ${result.exitCode}`;
}

export function isCrash(result: Pick<TurnResult, "exitCode" | "timedOut" | "rows" | "finalMessage" | "error">, elapsedMs: number, calledBeerus = false): boolean {
  return !calledBeerus && result.exitCode !== 0 && !result.timedOut && result.error === undefined && elapsedMs < crashWindowMs && result.rows.length === 0 && result.finalMessage === "";
}
const watchEveryMs = 1000;

export class CliAgent implements Agent {
  constructor(readonly spec: AgentSpec) {}

  get id(): string {
    return this.spec.id;
  }

  get modelId(): string {
    return this.spec.model;
  }

  async version(): Promise<string> {
    const res = await run(this.spec.cli, ["--version"], { timeoutMs: 20000 });
    return `${this.spec.cli} ${res.stdout.trim().split("\n")[0] ?? ""}`.trim();
  }

  command(req: TurnRequest): string[] {
    if (req.sessionId === undefined) return fill(this.spec.run, { prompt: req.prompt });
    return fill(this.spec.resume, { prompt: req.prompt, session: req.sessionId });
  }

  async runTurn(req: TurnRequest): Promise<TurnResult> {
    let result = await this.attempt(req);
    if (isCrash(result, result.elapsedMs, req.calledBeerus?.() ?? false)) result = await this.attempt(req);
    const { elapsedMs, ...turn } = result;
    if (isCrash(turn, elapsedMs, req.calledBeerus?.() ?? false)) return { ...turn, crash: `agent crashed: ${crashLine(turn)}` };
    return turn;
  }

  private attempt(req: TurnRequest): Promise<TurnResult & { elapsedMs: number }> {
    const started = Date.now();
    const [file, ...args] = this.command(req);
    return new Promise((resolve) => {
      const child = spawn(req.sandbox[0] ?? (file as string), [...req.sandbox.slice(1), ...(req.sandbox.length > 0 ? [file as string] : []), ...args], { cwd: req.workspace, env: req.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        if (child.pid) killGroup(child.pid, "SIGKILL");
      }, req.timeoutMs);
      child.stdout.on("data", (d) => {
        stdout += d.toString("utf8");
        if (req.stopWhen !== undefined && child.pid && req.stopWhen(parsers[this.spec.cli](stdout.split("\n")).rows)) killGroup(child.pid, "SIGKILL");
      });
      child.stderr.on("data", (d) => (stderr += d.toString("utf8")));
      const seen = new Map<number, string>();
      const watch = async () => {
        if (!child.pid) return;
        const age = Math.ceil((Date.now() - (req.runStartedAt ?? Date.now())) / 1000);
        try {
          for (const s of sightings(await processTable(), child.pid, age)) {
            seen.set(s.pid, s.command);
            process.kill(s.pid, "SIGKILL");
          }
        } catch {
          return;
        }
      };
      const watcher = setInterval(() => void watch(), watchEveryMs);
      let finished = false;
      const finish = (exitCode: number, error?: string) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        clearInterval(watcher);
        if (timedOut && child.pid) killGroup(child.pid, "SIGKILL");
        const parsed = parsers[this.spec.cli](stdout.split("\n"));
        void watch().then(() => resolve({ elapsedMs: Date.now() - started, ...parsed, modelId: parsed.modelId ?? this.spec.model, timedOut, exitCode, stderr: (stderr.trim() === "" ? stdoutError(stdout) : stderr).slice(-2000), error, computerUse: [...seen.entries()].map(([pid, cmd]) => `${pid} ${cmd}`), pgid: child.pid }));
      };
      child.on("error", (err) => finish(127, err.message));
      child.on("exit", (code) => setTimeout(() => finish(code ?? 1), drainMs));
      child.on("close", (code) => finish(code ?? 1));
    });
  }
}
