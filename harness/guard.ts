import { run } from "./proc.js";

export const computerUsePattern = /computer.?use|SkyComputerUse|cua_node|chrome-extension|playwright|puppeteer/i;

const searchTools = new Set(["grep", "ugrep", "egrep", "fgrep", "rg", "ps", "pgrep", "lsof", "cat", "sed", "head", "tail", "awk", "find", "ls", "echo", "less", "pkill"]);

function isSearchTool(command: string): boolean {
  const first = command.trim().split(/\s+/)[0] ?? "";
  return searchTools.has(first.split("/").pop() ?? "");
}

export type ProcRow = { pid: number; ppid: number; ageSeconds: number; command: string };

export function parseEtime(text: string): number {
  const [days, rest] = text.includes("-") ? (text.split("-") as [string, string]) : ["0", text];
  const parts = rest.split(":").map(Number);
  while (parts.length < 3) parts.unshift(0);
  const [h, m, s] = parts as [number, number, number];
  return Number(days) * 86400 + h * 3600 + m * 60 + s;
}

export function parsePs(output: string): ProcRow[] {
  const rows: ProcRow[] = [];
  for (const line of output.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), ageSeconds: parseEtime(m[3] as string), command: m[4] as string });
  }
  return rows;
}

export async function processTable(): Promise<ProcRow[]> {
  const res = await run("ps", ["-axo", "pid=,ppid=,etime=,command="], { timeoutMs: 10000 });
  return parsePs(res.stdout);
}

export function descendants(rows: ProcRow[], root: number): Set<number> {
  const found = new Set<number>([root]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rows) {
      if (!found.has(r.pid) && found.has(r.ppid)) {
        found.add(r.pid);
        grew = true;
      }
    }
  }
  return found;
}

export type Sighting = { pid: number; command: string; ours: boolean };

export function sightings(rows: ProcRow[], root: number, runAgeSeconds: number): Sighting[] {
  const tree = descendants(rows, root);
  return rows
    .filter((r) => r.pid !== process.pid && r.pid !== root && r.ageSeconds <= runAgeSeconds + 1 && computerUsePattern.test(r.command) && !isSearchTool(r.command))
    .map((r) => ({ pid: r.pid, command: r.command.slice(0, 200), ours: tree.has(r.pid) }));
}

export const computerUseReason = "computer use started";
