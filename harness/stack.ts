import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { parse } from "yaml";
import { Beerus, cleanEnv } from "./beerus.js";
import { baseSetupFile, benchTmp, initPortFlags, realBeerus, type PortRange, type Ports, type Slot } from "./paths.js";
import { alive, groupAlive, killGroup, run, sleep, waitFor } from "./proc.js";

export type BankInfo = { id: string; name: string; phase: string; port: number; api_port: number };

export function insideBench(p: string): boolean {
  const rel = path.relative(benchTmp, path.resolve(p));
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function removeWorkspace(dir: string): void {
  if (!insideBench(dir)) throw new Error(`refusing to delete ${dir}: not inside ${benchTmp}`);
  fs.rmSync(dir, { recursive: true, force: true });
}

export function baseBankIds(): string[] {
  const spec = parse(fs.readFileSync(baseSetupFile, "utf8")) as { spec: { banks: { id: string }[] } };
  return spec.spec.banks.map((b) => b.id);
}

const upReadyLine = "Press Ctrl+C to stop.";
const healthWaitMs = 90000;

export type Listener = { pid: number; port: number };

export async function listeners(): Promise<Listener[]> {
  const res = await run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpn"]);
  const out: Listener[] = [];
  let pid = 0;
  for (const line of res.stdout.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n")) {
      const port = Number(line.slice(line.lastIndexOf(":") + 1));
      if (Number.isInteger(port)) out.push({ pid, port });
    }
  }
  return out;
}

export async function cwdOf(pid: number): Promise<string | undefined> {
  const res = await run("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"]);
  const line = res.stdout.split("\n").find((l) => l.startsWith("n"));
  return line?.slice(1);
}

export async function safePids(pids: number[]): Promise<number[]> {
  const out: number[] = [];
  for (const pid of pids) {
    if (!Number.isInteger(pid) || pid <= 1) continue;
    const cwd = await cwdOf(pid);
    if (cwd !== undefined && insideBench(cwd)) out.push(pid);
  }
  return out;
}

export async function killRangeStragglers(range: PortRange): Promise<number[]> {
  const killed: number[] = [];
  for (const l of await listeners()) {
    if (l.port < range.min || l.port > range.max || killed.includes(l.pid)) continue;
    const cwd = await cwdOf(l.pid);
    if (cwd === undefined || !insideBench(cwd)) continue;
    process.kill(l.pid, "SIGKILL");
    killed.push(l.pid);
  }
  return killed;
}

export async function assertPortsFree(ports: Ports): Promise<void> {
  const wanted = new Set<number>([...Object.values(ports)]);
  const busy = (await listeners()).filter((l) => wanted.has(l.port));
  if (busy.length > 0) throw new Error(`ports ${busy.map((b) => b.port).join(", ")} are already in use; stop whatever holds them before running the benchmark`);
}

export function within(dir: string, p: string): boolean {
  const rel = path.relative(dir, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

const serverWords = 3;

export function isBeerusServer(command: string, binaryName = path.basename(realBeerus())): boolean {
  const tokens = command.trim().split(/\s+/);
  const name = path.basename(tokens[0] ?? "");
  if (name !== "beerus" && name !== binaryName) return false;
  const words = tokens.slice(1, 1 + serverWords);
  return words.includes("up") || (words.includes("run") && tokens.includes("--participant"));
}

export async function beerusIn(dir: string): Promise<number[]> {
  const table = await run("ps", ["-axo", "pid=,command="]);
  const pids: number[] = [];
  for (const line of table.stdout.split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (m && Number(m[1]) !== process.pid && isBeerusServer(m[2] as string)) pids.push(Number(m[1]));
  }
  if (pids.length === 0) return [];
  const res = await run("lsof", ["-a", "-p", pids.join(","), "-d", "cwd", "-Fpn"]);
  const out: number[] = [];
  let pid = 0;
  for (const line of res.stdout.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && insideBench(line.slice(1)) && within(dir, line.slice(1))) out.push(pid);
  }
  return out;
}

function signalOne(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
  }
}

const stopWaitMs = 45000;

export async function stopProcesses(pids: number[], waitMs = stopWaitMs): Promise<void> {
  const running = (pid: number) => alive(pid);
  for (const pid of pids) signalOne(pid, "SIGINT");
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline && pids.some(running)) await sleep(300);
  for (const pid of pids) if (running(pid)) signalOne(pid, "SIGKILL");
  await waitFor("beerus processes to exit", 20000, async () => (pids.some(running) ? undefined : true), 200);
}

export async function stopLeftovers(log: (line: string) => void): Promise<void> {
  const pids = await safePids(await beerusIn(benchTmp));
  if (pids.length === 0) return;
  log(`stopping ${pids.length} beerus ${pids.length === 1 ? "process" : "processes"} left in ${benchTmp} by an earlier batch: ${pids.join(", ")}`);
  await stopProcesses(pids);
}

export class Stack {
  readonly beerus: Beerus;
  upPid: number | undefined;

  readonly ports: Ports;
  readonly range: PortRange;

  constructor(readonly workspace: string, readonly label: string, readonly slot: Slot, kind: "shared" | "fresh") {
    this.beerus = new Beerus(workspace);
    this.ports = slot.ports[kind];
    this.range = slot.ranges[kind];
  }

  get stateDir(): string {
    return path.join(this.workspace, ".beerus");
  }

  logPath(): string {
    return path.join(this.slot.logs, `up-${this.label}.log`);
  }

  async create(): Promise<void> {
    removeWorkspace(this.workspace);
    fs.mkdirSync(this.workspace, { recursive: true });
    fs.mkdirSync(path.dirname(this.logPath()), { recursive: true });
  }

  async init(file: string = baseSetupFile): Promise<void> {
    await assertPortsFree(this.ports);
    await this.beerus.ok(["init", ...initPortFlags(this.ports), "-f", file]);
  }

  async start(): Promise<void> {
    fs.rmSync(this.logPath(), { force: true });
    const log = fs.openSync(this.logPath(), "a");
    const child = spawn(realBeerus(), ["up"], { cwd: this.workspace, env: cleanEnv(), detached: true, stdio: ["ignore", log, log] });
    child.unref();
    this.upPid = child.pid;
    let exited = false;
    child.on("exit", () => {
      exited = true;
    });
    try {
      await waitFor("beerus up to answer", 120000, async () => {
        if (exited) throw new Error(`beerus up exited early:\n${fs.readFileSync(this.logPath(), "utf8").slice(-2000)}`);
        if (!fs.readFileSync(this.logPath(), "utf8").includes(upReadyLine)) return undefined;
        const res = await this.beerus.run(["get", "banks", "--json"], { timeoutMs: 10000 });
        return res.code === 0 ? true : undefined;
      }, 500);
    } finally {
      fs.closeSync(log);
    }
  }

  async applyBase(): Promise<void> {
    await this.beerus.ok(["apply", "-f", baseSetupFile, "--wait", "5m"], { timeoutMs: 330000 });
    await this.waitBanksActive();
    await this.assertPorts();
  }

  async waitBanksActive(timeoutMs = 180000): Promise<void> {
    await waitFor("banks to become active", timeoutMs, async () => ((await this.banks()).every((b) => b.phase === "active") ? true : undefined), 500);
  }

  async unhealthy(): Promise<string | undefined> {
    if (!(await this.isRunning())) return "beerus stopped answering";
    try {
      await this.waitBanksActive(healthWaitMs);
      return undefined;
    } catch {
      const off = (await this.banks()).filter((b) => b.phase !== "active");
      return off.map((b) => `${b.id} is ${b.phase}`).join(", ") || "banks did not become active";
    }
  }

  async banks(): Promise<BankInfo[]> {
    const res = await this.beerus.jsonPlain<{ data: BankInfo[] }>(["bank", "list"]);
    return res.data;
  }

  async assertPorts(): Promise<void> {
    const ports = new Set<number>();
    const controlFile = path.join(this.stateDir, "control.json");
    if (fs.existsSync(controlFile)) {
      const control = JSON.parse(fs.readFileSync(controlFile, "utf8")) as { resources?: { allocated: { port?: number; api_port?: number } }[] };
      for (const r of control.resources ?? []) {
        if (r.allocated.port) ports.add(r.allocated.port);
        if (r.allocated.api_port) ports.add(r.allocated.api_port);
      }
    }
    if (await this.isRunning()) {
      for (const b of await this.banks()) {
        ports.add(b.port);
        ports.add(b.api_port);
      }
    }
    const { min, max } = this.range;
    const out = [...ports].filter((p) => p < min || p > max);
    if (out.length > 0) throw new Error(`stack uses ports outside ${min}-${max}: ${out.join(", ")}`);
  }

  setupName(): string | undefined {
    const file = path.join(this.stateDir, "control.json");
    if (!fs.existsSync(file)) return undefined;
    return (JSON.parse(fs.readFileSync(file, "utf8")) as { setup: string }).setup;
  }

  async workspaceUps(): Promise<number[]> {
    return beerusIn(this.workspace);
  }

  async stopUps(extraPids: number[] = [], includeOwn = true): Promise<void> {
    const own = includeOwn ? [this.upPid, ...(await this.workspaceUps())] : [];
    const wanted = [...new Set([...own, ...extraPids].filter((p): p is number => p !== undefined))];
    await stopProcesses(await safePids(wanted));
    if (!includeOwn) return;
    await killRangeStragglers(this.range);
    this.upPid = undefined;
  }

  async reset(): Promise<void> {
    const name = this.setupName();
    if (name === undefined) return;
    const res = await this.beerus.run(["reset", name]);
    if (res.code !== 0) throw new Error(`beerus reset ${name} exited ${res.code}: ${(res.stderr || res.stdout).trim()}`);
  }

  async teardown(extraPids: number[] = []): Promise<void> {
    await this.stopUps(extraPids);
    await this.reset();
    if (insideBench(this.workspace)) removeWorkspace(this.workspace);
  }

  async isRunning(): Promise<boolean> {
    return (await this.beerus.run(["get", "banks", "--json"], { timeoutMs: 15000 })).code === 0;
  }

  async drifted(): Promise<string | undefined> {
    const banks = await this.banks();
    const base = baseBankIds();
    const ids = banks.map((b) => b.id).sort();
    if (ids.join(",") !== [...base].sort().join(",")) return `banks are ${ids.join(", ")}`;
    const off = banks.find((b) => b.phase !== "active" && b.phase !== "suspended");
    if (off) return `${off.id} is ${off.phase}`;
    const partners = await this.beerus.json<{ data: unknown[] }>(["get", "partners"]);
    if (partners.data.length > 0) return "a partner app exists";
    return undefined;
  }

  async tidy(): Promise<void> {
    const banks = await this.banks();
    for (const b of banks) {
      await this.beerus.ok(["fault", "clear", "--bank", b.id, "--json"]);
      if (b.phase === "suspended") await this.beerus.ok(["bank", "resume", b.id]);
    }
    for (const name of fs.readdirSync(this.workspace)) {
      if (name === ".beerus") continue;
      fs.rmSync(path.join(this.workspace, name), { recursive: true, force: true });
    }
  }
}
