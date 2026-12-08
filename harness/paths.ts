import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const wrapperDir = path.join(repoRoot, "harness", "bin");
export const resultsDir = path.join(repoRoot, "results");
export const baseSetupFile = path.join(repoRoot, "base", "setup.yaml");
export const agentsFile = path.join(repoRoot, "agents.yml");
export const defaultCasesDir = path.join(repoRoot, "cases");
export const migrationsDir = path.join(repoRoot, "db", "migrations");

export const benchTmp = path.join(fs.realpathSync(os.tmpdir()), "agentbench");
export const runsRoot = path.join(benchTmp, "runs");

export type Ports = { partner: number; control: number; nibss: number; cbn: number; widget: number; health: number; connectControl: number };

export type PortRange = { min: number; max: number };

export type Slot = {
  index: number;
  root: string;
  sharedWorkspace: string;
  bin: string;
  socket: string;
  logs: string;
  ranges: { shared: PortRange; fresh: PortRange };
  ports: { shared: Ports; fresh: Ports };
};

const firstPort = 18400;
const slotSpan = 100;

function portsFrom(base: number): Ports {
  return { partner: base, control: base + 30, nibss: base + 31, cbn: base + 32, widget: base + 33, health: base + 34, connectControl: base + 35 };
}

export function slot(index: number): Slot {
  const root = path.join(benchTmp, `w${index}`);
  const base = firstPort + index * slotSpan;
  return {
    index,
    root,
    sharedWorkspace: path.join(root, "ws"),
    bin: path.join(root, "bin"),
    socket: path.join(root, "sock", "l.sock"),
    logs: path.join(root, "logs"),
    ranges: { shared: { min: base, max: base + slotSpan / 2 - 1 }, fresh: { min: base + slotSpan / 2, max: base + slotSpan - 1 } },
    ports: { shared: portsFrom(base + 10), fresh: portsFrom(base + 50) },
  };
}

export function freshWorkspace(s: Slot, caseId: string): string {
  return path.join(s.root, `fresh-${caseId}`);
}

export function initPortFlags(p: Ports): string[] {
  return [
    "--control-port", String(p.control),
    "--nibss-port", String(p.nibss),
    "--cbn-port", String(p.cbn),
    "--partner-port", String(p.partner),
    "--widget-port", String(p.widget),
    "--health-port", String(p.health),
    "--connect-control-port", String(p.connectControl),
  ];
}

export function realBeerus(): string {
  const found = execFileSync("which", ["-a", "beerus"], { encoding: "utf8" })
    .split("\n")
    .map((p) => p.trim())
    .filter((p) => p !== "" && !p.startsWith(wrapperDir));
  const first = found[0];
  if (!first) throw new Error("no beerus binary on PATH; install beerus or set AGENTBENCH_REAL_BEERUS");
  return first;
}

export function databaseUrl(): string {
  return process.env.AGENTBENCH_DATABASE_URL ?? "postgres:///agentbench";
}

export function adminDatabaseUrl(): string {
  return process.env.AGENTBENCH_ADMIN_URL ?? "postgres:///postgres";
}

export function databaseUrlFor(name: string): string {
  const url = new URL(adminDatabaseUrl());
  url.pathname = `/${name}`;
  return url.toString();
}
