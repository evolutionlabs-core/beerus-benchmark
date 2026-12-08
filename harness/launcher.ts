import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import { killGroup } from "./proc.js";

export type LauncherConfig = { socket: string; realBinary: string; callsFile: string; pidsFile: string; initFlags: string[] };

type Header = { argv: string[]; cwd: string; env: NodeJS.ProcessEnv; stdin: boolean };

const logLimit = 262144;
const killGraceMs = 10000;
const portFlags = ["--control-port", "--nibss-port", "--cbn-port", "--partner-port", "--widget-port", "--health-port", "--connect-control-port"];

function clip(text: string): string {
  if (text.length <= logLimit) return text;
  return text.slice(0, logLimit) + `\n[clipped ${text.length - logLimit} characters]`;
}

export function rewriteInit(argv: string[], initFlags: string[]): { argv: string[]; injected: string[] | null } {
  if (argv[0] !== "init" || argv.includes("--help") || argv.includes("-h")) return { argv, injected: null };
  const kept: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    const name = portFlags.find((f) => a === f || a.startsWith(f + "="));
    if (name === undefined) {
      kept.push(a);
      continue;
    }
    if (a === name) i++;
  }
  return { argv: [...kept, ...initFlags], injected: initFlags };
}

function signal(child: ChildProcess, sig: NodeJS.Signals): void {
  if (child.pid) killGroup(child.pid, sig);
}

function stop(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  signal(child, "SIGTERM");
  const timer = setTimeout(() => signal(child, "SIGKILL"), killGraceMs);
  timer.unref();
  child.once("exit", () => clearTimeout(timer));
}

export class Launcher {
  private readonly server: net.Server;
  private readonly children = new Set<ChildProcess>();

  private constructor(private readonly config: LauncherConfig) {
    this.server = net.createServer((conn) => this.serve(conn));
  }

  static async start(config: LauncherConfig): Promise<Launcher> {
    fs.rmSync(config.socket, { force: true });
    const l = new Launcher(config);
    await new Promise<void>((resolve, reject) => {
      l.server.once("error", reject);
      l.server.listen(config.socket, () => resolve());
    });
    fs.chmodSync(config.socket, 0o600);
    return l;
  }

  async close(): Promise<void> {
    for (const c of this.children) stop(c);
    const deadline = Date.now() + killGraceMs + 2000;
    while (this.children.size > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    fs.rmSync(this.config.socket, { force: true });
  }

  private record(entry: Record<string, unknown>): void {
    fs.appendFileSync(this.config.callsFile, JSON.stringify(entry) + "\n");
  }

  private serve(conn: net.Socket): void {
    let buffered = "";
    let child: ChildProcess | undefined;
    conn.on("error", () => undefined);
    conn.on("data", (chunk) => {
      buffered += chunk.toString("utf8");
      let nl;
      while ((nl = buffered.indexOf("\n")) >= 0) {
        const msg = JSON.parse(buffered.slice(0, nl)) as Record<string, unknown>;
        buffered = buffered.slice(nl + 1);
        if (child === undefined) child = this.launch(msg as unknown as Header, conn);
        else if (msg.t === "i") child.stdin?.write(Buffer.from(String(msg.d), "base64"));
        else if (msg.t === "ie") child.stdin?.end();
        else if (msg.t === "s") signal(child, msg.sig as NodeJS.Signals);
      }
    });
    conn.on("close", () => {
      if (child) stop(child);
    });
  }

  private launch(h: Header, conn: net.Socket): ChildProcess {
    const id = crypto.randomUUID();
    const started = Date.now();
    const at = new Date(started).toISOString();
    this.record({ id, at, argv: h.argv, cwd: h.cwd, exit_code: null, started: true });
    const { argv, injected } = rewriteInit(h.argv, this.config.initFlags);
    const child = spawn(this.config.realBinary, argv, { cwd: h.cwd, env: h.env, stdio: [h.stdin ? "pipe" : "ignore", "pipe", "pipe"], detached: true });
    this.children.add(child);
    if (h.argv[0] === "up" && child.pid) fs.appendFileSync(this.config.pidsFile, JSON.stringify({ pid: child.pid, cwd: h.cwd, at }) + "\n");
    child.stdin?.on("error", () => undefined);
    let stdout = "";
    let stderr = "";
    const send = (msg: Record<string, unknown>) => {
      if (!conn.destroyed) conn.write(JSON.stringify(msg) + "\n");
    };
    child.stdout?.on("data", (d: Buffer) => {
      stdout = clip(stdout + d.toString("utf8"));
      send({ t: "o", d: d.toString("base64") });
    });
    child.stderr?.on("data", (d: Buffer) => {
      stderr = clip(stderr + d.toString("utf8"));
      send({ t: "e", d: d.toString("base64") });
    });
    let finished = false;
    const done = (exit: number, error?: string) => {
      if (finished) return;
      finished = true;
      this.children.delete(child);
      const entry: Record<string, unknown> = { id, at, argv: h.argv, cwd: h.cwd, exit_code: exit, duration_ms: Date.now() - started, stdout, stderr: error ?? stderr };
      if (injected) Object.assign(entry, { sent_argv: argv, injected });
      this.record(entry);
      send({ t: "x", code: exit });
      conn.end();
    };
    child.on("error", (err) => done(127, err.message));
    child.on("close", (code, signal) => done(code ?? 128 + (signal === "SIGINT" ? 2 : signal === "SIGKILL" ? 9 : 15)));
    return child;
  }
}
