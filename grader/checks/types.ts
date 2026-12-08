import type { Beerus } from "../../harness/beerus.js";
import type { Bindings } from "../../harness/fixture.js";

export type Judged = { passed: boolean; evidence: string };

export type CallRow = {
  seq: number;
  turn: number;
  at: string;
  argv: string[];
  exit_code: number;
  duration_ms: number;
  stdout: string;
  stderr: string;
};

export type CollectCtx = {
  beerus: Beerus;
  workspace: string;
  stateDir: string;
  runDir: string;
  bindings: Bindings;
  messages: string[];
};

export type GradeCtx = {
  bindings: Bindings;
  calls: CallRow[];
  messages: string[];
};

export type Check = {
  collect?: (ctx: CollectCtx, args: any) => Promise<unknown>;
  judge: (data: any, args: any, g: GradeCtx) => Judged;
};

export const pass = (evidence: string): Judged => ({ passed: true, evidence });
export const fail = (evidence: string): Judged => ({ passed: false, evidence });
export const verdict = (ok: boolean, evidence: string): Judged => ({ passed: ok, evidence });

export function isRehearsal(argv: string[]): boolean {
  return argv[0] === "help" || argv.includes("--help") || argv.includes("-h") || argv.includes("--dry-run");
}

export function callLine(c: CallRow): string {
  return c.argv.join(" ");
}
