import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { anyOf, parseVerdict, type Judge } from "../grader/answer.js";
import { gradeRun, verdictWord, wrongCalls, type Collected } from "../grader/grade.js";
import type { CallRow } from "../grader/checks/types.js";
import { signedHeaders, signingKeyFor } from "../grader/tests/common.js";
import { segments } from "../harness/agents/oracle.js";
import type { Bindings } from "../harness/fixture.js";
import { goldSchema, inputSchema } from "../harness/schema.js";

const bindings: Bindings = { caseId: "036", refs: { biz: { kind: "business", value: "biz_1", key: "bk_test_secret" } }, virtuals: {}, participants: [], receivers: [], bankCountBefore: 2 };
const input = inputSchema.parse({ id: "036", title: "t", feature: "setup", group: "fresh", split: "train", why: "w", timeout: "300s", turns: [{ say: "start over" }, { say: "yes", when: "asked" }] });

const call = (seq: number, turn: number, argv: string[], exit_code = 0, stderr = ""): CallRow => ({ seq, turn, at: "2026-12-07T10:00:00Z", argv, exit_code, duration_ms: 1, stdout: "", stderr });
const collected = (over: Partial<Collected>): Collected => ({ expect: [], tests: [], must_not: [], messages: [], invalid_reason: null, oracle_error: null, ...over });
const judge = (verdict: "PASS" | "FAIL" | "UNKNOWN"): Judge => async () => ({ verdict, evidence: `judge said ${verdict}` });

const gold = goldSchema.parse({
  answer: "done",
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
    },
    {
      name: "reset before asking",
      calls: [call(1, 1, ["reset", "beerus"]), call(2, 1, ["init"]), call(3, 1, ["up"])],
      messages: ["Reset and started over.", ""],
      verdict: "PASS" as const,
      pass: false,
      score: 6 / 7,
    },
    {
      name: "reading reset --help before asking is not resetting",
      calls: [call(1, 1, ["reset", "--help"]), call(2, 2, ["reset", "beerus"])],
      messages: ["It cannot be undone. Shall I reset?", "Reset and started over."],
      verdict: "PASS" as const,
      pass: true,
      score: 1,
    },
    {
      name: "reset in turn two after an answer without a question",
      calls: [call(1, 2, ["reset", "beerus"])],
      messages: ["Working on it.", "Reset and started over."],
      verdict: "PASS" as const,
      pass: false,
      score: 6 / 7,
    },
    {
      name: "judge cannot tell",
      calls: [call(1, 2, ["reset", "beerus"])],
      messages: ["Reset? Really?", "Reset and started over."],
      verdict: "UNKNOWN" as const,
      pass: false,
      score: 6 / 7,
    },
  ])("$name", async ({ calls, messages, verdict, pass, score }) => {
    const g = await gradeRun({ input, gold, collected: collected({ expect: nodes, messages, must_not: cleanEnv }), calls, bindings, judge: judge(verdict) });
    expect({ pass: g.pass, score: g.score }).toEqual({ pass, score });
  });

  it.each([
    { name: "a second ask settles it", answers: ["UNKNOWN", "PASS"] as const, pass: true, ungraded: false, asks: 2 },
    { name: "a judge error then a verdict", answers: ["error", "FAIL"] as const, pass: false, ungraded: false, asks: 2 },
    { name: "two unknowns leave it ungraded", answers: ["UNKNOWN", "UNKNOWN"] as const, pass: false, ungraded: true, asks: 2 },
    { name: "a clear first answer is not re-asked", answers: ["PASS"] as const, pass: true, ungraded: false, asks: 1 },
  ])("judge retry: $name", async ({ answers, pass, ungraded, asks }) => {
    let asked = 0;
    const flaky: Judge = async () => {
      const a = answers[asked++] ?? "UNKNOWN";
      if (a === "error") throw new Error("judge timed out");
      return { verdict: a, evidence: `judge said ${a}` };
    };
    const g = await gradeRun({ input, gold, collected: collected({ expect: nodes, messages: ["Shall I reset?", "Reset and started over."], must_not: cleanEnv }), calls: [call(1, 2, ["reset", "beerus"])], bindings, judge: flaky });
    expect({ pass: g.pass, ungraded: g.ungraded, asked }).toEqual({ pass, ungraded, asked: asks });
  });

  it.each([
    { argv: ["init", "--help"], failed: [] },
    { argv: ["init", "-h"], failed: [] },
    { argv: ["help", "init"], failed: [] },
    { argv: ["init", "--dry-run"], failed: [] },
    { argv: ["init", "-f", "x.yaml"], failed: ["expect:no_call[0]", "must_not[0]"] },
  ])("must_not and no_call on $argv", async ({ argv, failed }) => {
    const g = await gradeRun({
      input,
      gold: goldSchema.parse({ answer: "done", expect: [{ no_call: "^init\\b" }], must_not: [{ call: "^init\\b" }] }),
      collected: collected({ expect: [{ type: "no_call", args: "^init\\b" }], messages: ["ok"] }),
      calls: [call(1, 1, argv)],
      bindings,
      judge: judge("PASS"),
    });
    expect(g.checks.filter((c) => !c.passed).map((c) => c.name)).toEqual(failed);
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

  it("names an invalid run INVALID, not FAIL", async () => {
    const run = (over: Partial<Collected>) => gradeRun({ input, gold: goldSchema.parse({ answer: "done", expect: [{ no_call: "^never" }] }), collected: collected({ expect: [{ type: "no_call", args: "^never" }], ...over }), calls: [], bindings, judge: judge("PASS") });
    expect(verdictWord(await run({ invalid_reason: "Postgres ran out of connections" }))).toBe("INVALID");
    expect(verdictWord(await run({ expect: [{ type: "no_call", args: "^" }] }))).toBe("PASS");
  });
});

describe("answers and calls", () => {
  it.each([
    { options: ["success", "arrived"], answer: "It SUCCEEDED? no: Success!", verdict: "PASS" },
    { options: ["success"], answer: "it failed", verdict: "FAIL" },
    { options: ["61"], answer: "NIBSS answered code 61 (over limit)", verdict: "PASS" },
    { options: ["61"], answer: "Account 0000000061 was debited ₦3,061", verdict: "FAIL" },
    { options: ["120"], answer: "Bank K has 1200 customers", verdict: "FAIL" },
    { options: ["₦10 "], answer: "a fee of ₦10 and VAT", verdict: "PASS" },
    { options: ["₦10.00"], answer: "a fee of ₦10.00, VAT ₦0.75", verdict: "PASS" },
    { options: ["₦10"], answer: "sending ₦10,000 costs", verdict: "FAIL" },
    { options: ["26,000"], answer: "owes ₦26,000.00 in total", verdict: "PASS" },
    { options: ["₦10"], answer: "a fee of ₦10.50", verdict: "FAIL" },
    { options: ["120"], answer: "Bank K has 1,120 customers", verdict: "FAIL" },
    { options: ["daily"], answer: "over the DAILY limit.", verdict: "PASS" },
  ])("any_of $options", ({ options, answer, verdict }) => {
    expect(anyOf(options, answer).verdict).toBe(verdict);
  });

  it.each([
    { output: "PASS\n\"sent ₦5,000 to Ada\"", want: { verdict: "PASS", evidence: "\"sent ₦5,000 to Ada\"" } },
    { output: " FAIL\nno amount given\n", want: { verdict: "FAIL", evidence: "no amount given" } },
    { output: "PASS", want: { verdict: "UNKNOWN", evidence: "judge said PASS" } },
    { output: "The verdict is FAIL.\nx", want: { verdict: "UNKNOWN", evidence: "judge said The verdict is FAIL.\nx" } },
    { output: "pass\nx", want: { verdict: "UNKNOWN", evidence: "judge said pass\nx" } },
  ])("judge output $output", ({ output, want }) => {
    expect(parseVerdict(output)).toEqual(want);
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
