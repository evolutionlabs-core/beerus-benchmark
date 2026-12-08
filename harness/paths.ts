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
export const sharedWorkspace = path.join(benchTmp, "ws");
export const runsRoot = path.join(benchTmp, "runs");

export function freshWorkspace(caseId: string): string {
  return path.join(benchTmp, `fresh-${caseId}`);
}

export const portRange = { min: 18400, max: 18490 };

export const stackPorts = {
  partner: 18410,
  control: 18470,
  nibss: 18471,
  cbn: 18472,
  widget: 18473,
  health: 18474,
  connectControl: 18475,
} as const;

export function initPortFlags(): string[] {
  return [
    "--control-port", String(stackPorts.control),
    "--nibss-port", String(stackPorts.nibss),
    "--cbn-port", String(stackPorts.cbn),
    "--partner-port", String(stackPorts.partner),
    "--widget-port", String(stackPorts.widget),
    "--health-port", String(stackPorts.health),
    "--connect-control-port", String(stackPorts.connectControl),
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
