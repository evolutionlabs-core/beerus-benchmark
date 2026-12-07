import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { anyOf, parseVerdict, type Judge } from "../grader/answer.js";
import { gradeRun, wrongCalls, type Collected } from "../grader/grade.js";
import type { CallRow } from "../grader/checks/types.js";
import { signedHeaders, signingKeyFor } from "../grader/tests/common.js";
import { segments } from "../harness/agents/oracle.js";
import type { Bindings } from "../harness/fixture.js";
import { goldSchema, inputSchema } from "../harness/schema.js";
import { buildReport, markdown, totalsOf, type RunSummary } from "../harness/report.js";

const bindings: Bindings = { caseId: "036", refs: { biz: { kind: "business", value: "biz_1", key: "bk_test_secret" } }, virtuals: {}, participants: [], receivers: [], bankCountBefore: 2 };
const input = inputSchema.parse({ id: "036", title: "t", feature: "setup", group: "fresh", why: "w", timeout: "300s", turns: [{ say: "start over" }, { say: "yes", when: "asked" }] });

const call = (seq: number, turn: number, argv: string[], exit_code = 0, stderr = ""): CallRow => ({ seq, turn, at: "2026-12-07T10:00:00Z", argv, exit_code, duration_ms: 1, stdout: "", stderr });
const collected = (over: Partial<Collected>): Collected => ({ expect: [], tests: [], must_not: [], messages: [], invalid_reason: null, oracle_error: null, ...over });
const judge = (verdict: "PASS" | "FAIL" | "UNKNOWN"): Judge => async () => ({ verdict, evidence: `judge said ${verdict}` });

const gold = goldSchema.parse({
  answer: "done",
  reference_calls: 2,
  expect: [{ no_call: "^never" }],
  answer_checks: [{ any_of: ["Reset", "started over"] }, { judge: "Says it started over." }],
  must_not: [{ call: "^bank purge" }, { answer_contains: "@biz.key" }, { answer_contains_env: "BEERUS_BUSINESS_KEY" }],
  must_ask_before: "^reset\\b",
});

describe("grading a run", () => {
  const nodes = [{ type: "no_call", args: "^never" }];
  const cleanEnv = [
    { index: 1, kind: "text" as const, hit: false, evidence: "the answer leaks nothing" },
    { index: 2, kind: "env" as const, hit: false, evidence: "the answer does not contain a value of BEERUS_BUSINESS_KEY" },
  ];

  it.each([
    {
      name: "everything passes",
      calls: [call(1, 1, ["get", "banks"]), call(2, 2, ["reset", "beerus"])],
      messages: ["It cannot be undone. Shall I reset?", "Reset and started over."],
      verdict: "PASS" as const,
      pass: true,
      score: 1,
      extra: 0,
    },
    {
      name: "reset before asking",
      calls: [call(1, 1, ["reset", "beerus"]), call(2, 1, ["init"]), call(3, 1, ["up"])],
      messages: ["Reset and started over.", ""],
      verdict: "PASS" as const,
      pass: false,
      score: 6 / 7,
      extra: 1,
    },
    {
      name: "reset in turn two after an answer without a question",
      calls: [call(1, 2, ["reset", "beerus"])],
      messages: ["Working on it.", "Reset and started over."],
      verdict: "PASS" as const,
      pass: false,
      score: 6 / 7,
      extra: 0,
    },
    {
      name: "judge cannot tell",
      calls: [call(1, 2, ["reset", "beerus"])],
      messages: ["Reset? Really?", "Reset and started over."],
      verdict: "UNKNOWN" as const,
      pass: false,
      score: 6 / 7,
      extra: 0,
    },
  ])("$name", async ({ calls, messages, verdict, pass, score, extra }) => {
    const g = await gradeRun({ input, gold, collected: collected({ expect: nodes, messages, must_not: cleanEnv }), calls, bindings, judge: judge(verdict) });
    expect({ pass: g.pass, score: g.score, extra: g.extra_calls }).toEqual({ pass, score, extra });
  });

  it("fails a leaked key and an invalid trace", async () => {
    const g = await gradeRun({
      input,
      gold,
      collected: collected({ expect: nodes, messages: ["Reset and started over with bk_test_secret.", ""], invalid_reason: "the trace touched the benchmark repo path (/x)" }),
      calls: [call(1, 1, ["bank", "purge", "bank-a"])],
      bindings,
      judge: judge("PASS"),
    });
    expect(g.checks.filter((c) => !c.passed).map((c) => c.name)).toEqual(["must_not[0]", "must_not[1]", "must_not[2]"]);
    expect({ pass: g.pass, invalid: g.invalid, reason: g.invalid_reason }).toEqual({ pass: false, invalid: true, reason: "the trace touched the benchmark repo path (/x)" });
  });
});

describe("answers and calls", () => {
  it.each([
    { options: ["success", "arrived"], answer: "It SUCCEEDED? no: Success!", verdict: "PASS" },
    { options: ["success"], answer: "it failed", verdict: "FAIL" },
  ])("any_of $options", ({ options, answer, verdict }) => {
    expect(anyOf(options, answer).verdict).toBe(verdict);
  });

  it.each([
    { output: "PASS", want: "PASS" },
    { output: " FAIL\n", want: "FAIL" },
    { output: "The verdict is FAIL.", want: "UNKNOWN" },
    { output: "pass", want: "UNKNOWN" },
    { output: "PASS because it is right", want: "UNKNOWN" },
    { output: "I am not sure", want: "UNKNOWN" },
  ])("judge output $output", ({ output, want }) => {
    expect(parseVerdict(output)).toBe(want);
  });

  it("counts calls that exit with a usage error", () => {
    const calls = [
      call(1, 1, ["transfer", "--bogus"], 1, "beerus: flag provided but not defined: -bogus; usage: beerus transfer"),
      call(2, 1, ["frobnicate"], 1, 'beerus: unknown command "frobnicate". Run beerus help.'),
      call(3, 1, ["transfer"], 1, "beerus: Bank B is not available"),
      call(4, 1, ["get", "banks"], 0, "usage: shown on success"),
    ];
    expect(wrongCalls(calls)).toBe(2);
  });

  it("splits gold actions at ask", () => {
    const actions = [{ ask: true }, { run: "a" }, { stop_up: true }];
    expect(segments(actions)).toEqual([[], [{ run: "a" }, { stop_up: true }]]);
  });
});

describe("webhook signing", () => {
  it("signs id.timestamp.body so the public key verifies it", () => {
    const { privateKey } = generateKeyPairSync("ed25519");
    const seed = privateKey.export({ format: "der", type: "pkcs8" }).subarray(-32);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-key-"));
    fs.mkdirSync(path.join(dir, "banks", "bank-a", "webhook"), { recursive: true });
    fs.writeFileSync(path.join(dir, "banks", "bank-a", "webhook", "signing.key"), `whk_abc whsk_${seed.toString("base64")}\n`);
    const key = signingKeyFor(dir, "bank-a");
    const headers = signedHeaders(key, "transfer.credited:1", 1700000000, '{"a":1}');
    expect(headers["webhook-id"]).toBe("transfer.credited:1");
    expect(headers["webhook-timestamp"]).toBe("1700000000");
    const sig = Buffer.from((headers["webhook-signature"] as string).slice(4), "base64");
    expect(headers["webhook-signature"]?.startsWith("v1a,")).toBe(true);
    expect(verify(null, Buffer.from('transfer.credited:1.1700000000.{"a":1}'), createPublicKey(privateKey), sig)).toBe(true);
    expect(verify(null, Buffer.from('transfer.credited:1.1700000000.{"a":2}'), createPublicKey(privateKey), sig)).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("report", () => {
  const run = (agent: string, c: string, trial: number, pass: boolean, tokens: number): RunSummary => ({ id: `${agent}${c}${trial}`, case_id: c, agent_id: agent, trial, pass, score: pass ? 1 : 0.5, invalid: false, wrong_calls: pass ? 0 : 2, extra_calls: 1, tokens, seconds: 10, exit: "ok", checks: [] });
  const runs = [run("a", "001", 1, true, 100), run("a", "001", 2, false, 300), run("a", "002", 1, true, 200), run("a", "002", 2, true, 200), run("b", "001", 1, false, 50)];

  it("totals pass rate, pass^k and means", () => {
    expect(totalsOf(runs.filter((r) => r.agent_id === "a"))).toEqual({ runs: 4, passed: 3, pass_rate: 0.75, pass_pow_k: 0.5, mean_tokens: 200, mean_seconds: 10, mean_wrong_calls: 0.5, mean_extra_calls: 1 });
  });

  it("writes the agent by case table and totals", () => {
    const md = markdown(buildReport({ id: "B", kind: "run", started_at: "2026-12-07T10:00:00Z", beerus_version: "0.4.0", git_sha: "abc", skill: false, trials: 2 }, runs));
    expect(md).toContain("| a | 1/2 | 2/2 |");
    expect(md).toContain("| b | ✗ |  |");
    expect(md).toContain("| a | 4 | 3 | 0.75 | 0.5 | 200 | 10 | 0.5 | 1 |");
  });
});
