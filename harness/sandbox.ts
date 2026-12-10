import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type SandboxSpec = {
  home: string;
  hidden: string[];
  visible: string[];
  homeAllowed: string[];
  blockedBinaries: string[];
};

export const cliHomePaths: Record<string, string[]> = {
  claude: [".claude", ".claude.json"],
  opencode: [],
  codex: [],
  oracle: [],
};

const macHomePaths = ["Library/Keychains", "Library/Preferences", "Library/Caches"];

function inside(parent: string, p: string): boolean {
  const rel = path.relative(parent, p);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function which(name: string): string | undefined {
  try {
    return execFileSync("which", [name], { encoding: "utf8" }).trim() || undefined;
  } catch {
    return undefined;
  }
}

export function installRoots(home: string, executables: string[]): string[] {
  const out = new Set<string>();
  for (const exe of executables) {
    for (const p of [exe, fs.existsSync(exe) ? fs.realpathSync(exe) : exe]) {
      if (!inside(home, p)) continue;
      out.add(path.join(home, path.relative(home, p).split(path.sep)[0] as string));
    }
  }
  return [...out];
}

export function homeAllowedFor(cli: string, home = os.homedir(), platform = process.platform): string[] {
  const rel = [...(cliHomePaths[cli] ?? []), ...(platform === "darwin" ? macHomePaths : [])];
  const exes = [process.execPath, ...(cli === "oracle" ? [] : [which(cli)].filter((p): p is string => p !== undefined))];
  return [...rel.map((r) => path.join(home, r)), ...installRoots(home, exes)];
}

export function bwrapArgs(s: SandboxSpec): string[] {
  const args = ["bwrap", "--die-with-parent", "--dev-bind", "/", "/", "--tmpfs", s.home];
  for (const p of s.homeAllowed) if (fs.existsSync(p)) args.push("--bind", p, p);
  for (const p of s.hidden) if (!inside(s.home, p) && fs.existsSync(p)) args.push("--tmpfs", p);
  for (const p of s.visible) if (fs.existsSync(p)) args.push("--bind", p, p);
  for (const b of s.blockedBinaries) if (!inside(s.home, b) && fs.existsSync(b) && fs.realpathSync(b) === b) args.push("--ro-bind", "/dev/null", b);
  return [...args, "--"];
}

function quote(p: string): string {
  return JSON.stringify(p);
}

export function ancestors(paths: string[]): string[] {
  const out = new Set<string>();
  for (const p of paths) {
    for (let dir = path.dirname(p); dir !== path.dirname(dir); dir = path.dirname(dir)) out.add(dir);
  }
  return [...out].sort();
}

export function seatbeltProfile(s: SandboxSpec): string {
  const lines = ["(version 1)", "(allow default)", `(deny file-read* file-write* (subpath ${quote(s.home)}))`];
  for (const p of s.homeAllowed) lines.push(`(allow file-read* file-write* (subpath ${quote(p)}))`);
  for (const p of s.hidden) lines.push(`(deny file-read* file-write* (subpath ${quote(p)}))`);
  for (const p of s.visible) lines.push(`(allow file-read* file-write* (subpath ${quote(p)}))`);
  lines.push("(allow file-read-metadata)");
  for (const p of ancestors(s.visible)) lines.push(`(allow file-read* (literal ${quote(p)}))`);
  for (const b of s.blockedBinaries) lines.push(`(deny file-read* process-exec (literal ${quote(b)}))`);
  return lines.join("\n");
}

export function sandboxPrefix(s: SandboxSpec, platform = process.platform): string[] {
  if (process.env.AGENTBENCH_SANDBOX === "off") return [];
  if (platform === "linux") {
    if (which("bwrap") === undefined) throw new Error("bwrap is not installed; install bubblewrap (apt install bubblewrap) or set AGENTBENCH_SANDBOX=off");
    return bwrapArgs(s);
  }
  if (platform === "darwin") return ["/usr/bin/sandbox-exec", "-p", seatbeltProfile(s)];
  throw new Error(`no sandbox for ${platform}; set AGENTBENCH_SANDBOX=off to run without one`);
}

export function binaryPaths(bin: string): string[] {
  const real = fs.realpathSync(bin);
  return real === bin ? [bin] : [bin, real];
}
