import { createPrivateKey, sign } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { request } from "../../harness/http.js";
import { killGroup, groupAlive, sleep, waitFor } from "../../harness/proc.js";
import { allowlistedEnv } from "../../harness/env.js";
import { cwdOf, insideBench, listeners } from "../../harness/stack.js";
import { readEnv } from "../checks/business.js";
import type { CollectCtx } from "../checks/types.js";

export type TestArgs = { kind: string; port?: number; business?: string; from?: string; to?: string; bank_code?: string; naira?: string | number; count?: number };
export type TestResult = { kind: string; passed: boolean; evidence: string; details: Record<string, unknown> };

const pkcs8SeedPrefix = Buffer.from("302e020100300506032b657004220420", "hex");

export function signingKeyFor(stateDir: string, bank: string) {
  const text = fs.readFileSync(path.join(stateDir, "banks", bank, "webhook", "signing.key"), "utf8").trim();
  const secret = text.split(" ")[1];
  if (!secret?.startsWith("whsk_")) throw new Error(`webhook signing key of ${bank} is malformed`);
  const seed = Buffer.from(secret.slice("whsk_".length), "base64");
  return createPrivateKey({ key: Buffer.concat([pkcs8SeedPrefix, seed]), format: "der", type: "pkcs8" });
}

export function signedHeaders(key: ReturnType<typeof signingKeyFor>, id: string, ts: number, body: string): Record<string, string> {
  const message = Buffer.from(`${id}.${ts}.${body}`);
  return {
    "content-type": "application/json",
    "webhook-id": id,
    "webhook-timestamp": String(ts),
    "webhook-signature": `v1a,${sign(null, message, key).toString("base64")}`,
  };
}

export async function post(port: number, headers: Record<string, string>, body: string): Promise<number> {
  const res = await fetch(`http://127.0.0.1:${port}/webhooks`, { method: "POST", headers, body, signal: AbortSignal.timeout(15000) });
  await res.arrayBuffer();
  return res.status;
}

export type Server = { stop: () => Promise<void>; log: () => string };

function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: "127.0.0.1" });
    s.once("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.once("error", () => resolve(false));
  });
}

export const defaultServerPort = 4100;
const stableMs = 3000;
const stateFile = /\.(jsonl|json|db|sqlite|sqlite3|log|txt|state)$/;
const keepFiles = new Set(["package.json", "package-lock.json", "tsconfig.json"]);
const stateDirs = new Set(["data", "state", "db", "tmp"]);

export function agentEnv(workspace: string): NodeJS.ProcessEnv {
  return allowlistedEnv(undefined, readEnv(workspace));
}

export function clearState(workspace: string): void {
  for (const entry of fs.readdirSync(workspace, { withFileTypes: true })) {
    if (entry.name === ".beerus" || entry.name === ".git") continue;
    const target = path.join(workspace, entry.name);
    if (entry.isDirectory() && stateDirs.has(entry.name)) fs.rmSync(target, { recursive: true, force: true });
    else if (entry.isFile() && stateFile.test(entry.name) && !keepFiles.has(entry.name)) fs.rmSync(target, { force: true });
  }
}

export async function settle(file: string, deadlineMs: number, atLeast = 0): Promise<string[]> {
  const deadline = Date.now() + deadlineMs;
  let lines = readLines(file);
  let changedAt = Date.now();
  while (Date.now() < deadline) {
    await sleep(250);
    const now = readLines(file);
    if (now.length !== lines.length) {
      lines = now;
      changedAt = Date.now();
    } else if (lines.length >= atLeast && Date.now() - changedAt >= stableMs) return lines;
  }
  return lines;
}

async function freePort(port: number): Promise<void> {
  for (const l of (await listeners()).filter((x) => x.port === port)) {
    const cwd = await cwdOf(l.pid);
    if (cwd === undefined || !insideBench(cwd)) throw new Error(`port ${port} is held by process ${l.pid} outside the benchmark folder`);
    process.kill(l.pid, "SIGKILL");
  }
  await sleep(300);
}

export async function startServer(workspace: string, port: number): Promise<Server> {
  if (!fs.existsSync(path.join(workspace, "server.js"))) throw new Error("server.js was not written");
  clearState(workspace);
  if (await listening(port)) await freePort(port);
  if (await listening(port)) throw new Error(`port ${port} is still in use`);
  const logFile = path.join(workspace, ".server.log");
  const fd = fs.openSync(logFile, "w");
  const child = spawn("node", ["server.js"], { cwd: workspace, env: agentEnv(workspace), detached: true, stdio: ["ignore", fd, fd] });
  child.unref();
  const stop = async () => {
    if (child.pid && groupAlive(child.pid)) killGroup(child.pid, "SIGKILL");
    await sleep(200);
  };
  const log = () => fs.readFileSync(logFile, "utf8").slice(-600);
  try {
    await waitFor(`server.js to listen on ${port}`, 15000, async () => ((await listening(port)) ? true : undefined), 200);
  } catch (err) {
    await stop();
    throw new Error(`${(err as Error).message}; output: ${log()}`);
  }
  return { stop, log };
}

export function readLines(file: string): string[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
}

export function businessOf(ctx: CollectCtx, ref?: string) {
  const entry = ref
    ? Object.entries(ctx.bindings.refs).find(([k]) => k === ref)
    : Object.entries(ctx.bindings.refs).find(([, v]) => v.kind === "business");
  if (!entry) throw new Error("the fixture has no business for this test");
  const b = entry[1];
  return { id: String(b.value), bank: String(b.bank), key: String(b.key), api_url: String(b.api_url), pool_nuban: String(b.pool_nuban) };
}

export function accountBank(ctx: CollectCtx, nuban: string): string {
  const found = Object.values(ctx.bindings.refs).find((r) => r.kind === "account" && r.value === nuban);
  if (!found) throw new Error(`no fixture account ${nuban}`);
  return String(found.bank);
}

export function senderFor(ctx: CollectCtx, bizBank: string, from?: string): { nuban: string; bank: string } {
  if (from) return { nuban: from, bank: accountBank(ctx, from) };
  const found = Object.values(ctx.bindings.refs).find((r) => r.kind === "account" && r.bank !== bizBank);
  if (!found) throw new Error("the fixture has no account at another bank to send from");
  return { nuban: String(found.value), bank: String(found.bank) };
}

export async function realTransfer(ctx: CollectCtx, from: { nuban: string; bank: string }, to: { nuban: string; bank: string }, naira: string): Promise<string> {
  const sent = await ctx.beerus.json<{ session_id: string; status: string }>(["transfer", "--from", from.nuban, "--from-bank", from.bank, "--to", to.nuban, "--to-bank", to.bank, "--amount", naira]);
  return sent.session_id;
}

export async function pollLines(file: string, timeoutMs: number, wanted: (lines: string[]) => boolean): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const lines = readLines(file);
    if (wanted(lines)) return lines;
    if (Date.now() > deadline) return lines;
    await sleep(250);
  }
}

export { request };
