import path from "node:path";
import { repoRoot } from "./paths.js";

const plainKeys = ["HOME", "USER", "LOGNAME", "SHELL", "TERM", "LANG", "LC_ALL", "TMPDIR"];
const authPrefixes = ["ANTHROPIC_", "OPENAI_", "OPENCODE_", "CODEX_", "CLAUDE_"];

export function cleanPath(wrapperDir: string | undefined, source = process.env.PATH ?? ""): string {
  const parts = source.split(path.delimiter).filter((p) => p !== "" && !p.includes(repoRoot));
  return [...(wrapperDir ? [wrapperDir] : []), ...parts.filter((p) => p !== wrapperDir)].join(path.delimiter);
}

export function allowlistedEnv(wrapperDir: string | undefined, extra: Record<string, string> = {}, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const k of plainKeys) if (source[k] !== undefined) env[k] = source[k];
  for (const [k, v] of Object.entries(source)) if (authPrefixes.some((p) => k.startsWith(p))) env[k] = v;
  env.PATH = cleanPath(wrapperDir, source.PATH);
  return { ...env, ...extra };
}
