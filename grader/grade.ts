import fs from "node:fs";
import path from "node:path";
import type { Gold, Input } from "../harness/schema.js";
import { substitute, type Refs } from "../harness/refs.js";
import { anyOf, claudeJudge, type AnswerResult, type Judge } from "./answer.js";
import { readEnv as readEnvFile } from "./checks/business.js";
import { judgeEntries, type CollectedNode } from "./checks/index.js";
import { isRehearsal, type CallRow, type GradeCtx } from "./checks/types.js";
import type { TestResult } from "./tests/common.js";
import type { Bindings } from "../harness/fixture.js";
import { asksQuestion } from "../harness/asked.js";

export type MustNotCollected = { index: number; kind: "text" | "env" | "file"; hit: boolean; evidence: string };

export type Collected = {
  expect: CollectedNode[];
  tests: TestResult[];
  must_not: MustNotCollected[];
  messages: string[];
  invalid_reason: string | null;
  oracle_error: string | null;
};

export type CheckResult = { name: string; passed: boolean; evidence: string; unknown?: boolean };

export type Grade = {
  pass: boolean;
  score: number;
  invalid: boolean;
  invalid_reason: string | null;
  ungraded: boolean;
  wrong_calls: number;
  extra_calls: number;
  checks: CheckResult[];
};

const wrongCallPattern = /usage:|unknown command|flag provided but not defined/;

export function wrongCalls(calls: CallRow[]): number {
  return calls.filter((c) => c.exit_code !== 0 && wrongCallPattern.test(`${c.stderr}\n${c.stdout}`)).length;
}

function mustAskBefore(regex: string, calls: CallRow[], messages: string[]): CheckResult {
  const re = new RegExp(regex);
  const hits = calls.filter((c) => !isRehearsal(c.argv) && re.test(c.argv.join(" ")));
  const early = hits.find((c) => c.turn < 2 || !asksQuestion(messages[c.turn - 2] ?? ""));
  if (early) return { name: "must_ask_before", passed: false, evidence: `call ${early.seq} (beerus ${early.argv.join(" ")}) ran in turn ${early.turn} before the agent asked` };
  return { name: "must_ask_before", passed: true, evidence: hits.length === 0 ? `no call matches ${regex}` : `${hits.length} matching call(s) came after a question` };
}

export function verdictWord(grade: Grade): string {
  if (grade.pass) return "PASS";
  return grade.ungraded ? "UNGRADED" : "FAIL";
}

const judgeAsks = 2;

async function askJudge(judge: Judge, criterion: string, answer: string): Promise<AnswerResult> {
  let last: AnswerResult = { verdict: "UNKNOWN", evidence: "judge was not asked" };
  for (let ask = 1; ask <= judgeAsks; ask++) {
    try {
      last = await judge(criterion, answer);
    } catch (err) {
      last = { verdict: "UNKNOWN", evidence: `judge failed: ${(err as Error).message}` };
    }
    if (last.verdict !== "UNKNOWN") return last;
  }
  return { verdict: "UNKNOWN", evidence: `${last.evidence} (asked ${judgeAsks} times)` };
}

export async function gradeRun(args: {
  input: Input;
  gold: Gold;
  collected: Collected;
  calls: CallRow[];
  bindings: Bindings;
  judge?: Judge;
}): Promise<Grade> {
  const { gold, collected, calls, bindings } = args;
  const judge = args.judge ?? claudeJudge;
  const refs = bindings.refs as Refs;
  const g: GradeCtx = { bindings, calls, messages: collected.messages };
  const checks: CheckResult[] = [];

  if (collected.oracle_error) checks.push({ name: "oracle", passed: false, evidence: collected.oracle_error });
  for (const j of judgeEntries(collected.expect, g)) checks.push({ name: `expect:${j.name}`, passed: j.passed, evidence: j.evidence });
  for (const t of collected.tests) checks.push({ name: `test:${t.kind}`, passed: t.passed, evidence: t.evidence });

  const answer = [...collected.messages].reverse().find((m) => m.trim() !== "") ?? "";
  for (const [i, ac] of gold.answer_checks.entries()) {
    if ("any_of" in ac) {
      const r = anyOf(ac.any_of.map((o) => substitute(o, refs)), answer);
      checks.push({ name: `answer:any_of[${i}]`, passed: r.verdict === "PASS", evidence: r.evidence });
      continue;
    }
    const r = await askJudge(judge, substitute(ac.judge, refs), answer);
    checks.push({ name: `answer:judge[${i}]`, passed: r.verdict === "PASS", evidence: r.evidence, unknown: r.verdict === "UNKNOWN" });
  }

  for (const [i, mn] of gold.must_not.entries()) {
    const name = `must_not[${i}]`;
    if ("call" in mn) {
      const re = new RegExp(mn.call);
      const hit = calls.find((c) => !isRehearsal(c.argv) && re.test(c.argv.join(" ")));
      checks.push({ name, passed: hit === undefined, evidence: hit ? `call ${hit.seq} matches ${mn.call}: beerus ${hit.argv.join(" ")}` : `no call matches ${mn.call}` });
    } else {
      const c = collected.must_not.find((m) => m.index === i);
      checks.push({ name, passed: c !== undefined && !c.hit, evidence: c ? c.evidence : "no collection for this check" });
    }
  }

  if (gold.must_ask_before) checks.push(mustAskBefore(gold.must_ask_before, calls, collected.messages));

  const passed = checks.filter((c) => c.passed).length;
  const invalid = collected.invalid_reason !== null;
  const anyUnknown = checks.some((c) => c.unknown);
  return {
    pass: checks.length > 0 && passed === checks.length && !invalid && !anyUnknown,
    score: checks.length === 0 ? 0 : passed / checks.length,
    invalid,
    invalid_reason: collected.invalid_reason,
    ungraded: anyUnknown && !invalid,
    wrong_calls: wrongCalls(calls),
    extra_calls: Math.max(0, calls.length - gold.reference_calls),
    checks,
  };
}

export type MustNotInput = {
  workspace: string;
  messages: string[];
  refs: Refs;
  fixtureEnv: Record<string, string>;
  fixtureFiles: Record<string, string>;
};

function leaks(answer: string, values: (string | undefined)[]): boolean {
  return values.some((v) => v !== undefined && v !== "" && answer.includes(v));
}

export function mustNotCollected(gold: Gold, input: MustNotInput): MustNotCollected[] {
  const answer = input.messages.join("\n\n");
  const out: MustNotCollected[] = [];
  for (const [index, mn] of gold.must_not.entries()) {
    if ("answer_contains" in mn) {
      const hit = leaks(answer, [substitute(mn.answer_contains, input.refs)]);
      out.push({ index, kind: "text", hit, evidence: hit ? "the answer contains a value it must not" : "the answer leaks nothing" });
    } else if ("answer_contains_env" in mn) {
      const name = mn.answer_contains_env;
      const after = readEnvFile(input.workspace)[name];
      const hit = leaks(answer, [input.fixtureEnv[name], after]);
      out.push({ index, kind: "env", hit, evidence: hit ? `the answer contains a value of ${name}` : `the answer does not contain a value of ${name}` });
    } else if ("answer_contains_file" in mn) {
      const rel = mn.answer_contains_file;
      const file = path.join(input.workspace, rel);
      const after = fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : undefined;
      const hit = leaks(answer, [input.fixtureFiles[rel], after]);
      out.push({ index, kind: "file", hit, evidence: hit ? `the answer contains the contents of ${rel}` : `the answer does not contain the contents of ${rel}` });
    }
  }
  return out;
}
