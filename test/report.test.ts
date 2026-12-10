import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { benchmark, compare, loadResultsFile } from "../harness/compare.js";
import { readme, writeRun } from "../harness/report.js";
import { buildResults, type CaseInfo, type ResultRow, type Results } from "../harness/results.js";

const cases: CaseInfo[] = [
  { id: "001", title: "Check balance", feature: "banking", split: "train" },
  { id: "002", title: "Send money", feature: "banking", split: "train" },
  { id: "003", title: "Add bank", feature: "banks", split: "holdout" },
];

const row = (agent: string, c: string, pass: boolean, over: Partial<ResultRow> = {}): ResultRow => ({ agent, case: c, trial: 1, pass, score: pass ? 1 : 0.5, invalid: false, invalid_reason: null, ungraded: false, skill_loaded: null, seconds: 10, tokens_in: 60, tokens_out: 40, wrong_calls: pass ? 0 : 2, error: false, checks: { "expect:balance[0]": pass, "answer:judge[0]": true }, ...over });

function make(label: string, started: string, rows: ResultRow[], trials = 1): Results {
  return buildResults({
    batch_id: `${label}-id`,
    label,
    kind: "run",
    started_at: started,
    ended_at: started,
    beerus_version: "0.4.0",
    benchmark_git_sha: "abc1234",
    skill: false,
    skill_sha: null,
    cases_sha: "c1",
    trials,
    agents: [
      { id: "a", cli: "claude", model: "m1", agent_version: "1" },
      { id: "b", cli: "codex", model: "m2", agent_version: "2" },
    ],
    cases,
    results: rows,
  });
}

const first = make("first run", "2026-12-07T10:00:00.000Z", [row("a", "001", true), row("a", "002", false), row("a", "003", true), row("b", "001", false), row("b", "002", false, { invalid: true, invalid_reason: "x" }), row("b", "003", true)]);
const second = make("second run", "2026-12-08T09:30:00.000Z", [row("a", "001", true), row("a", "002", true), row("a", "003", false), row("b", "001", true), row("b", "002", false), row("b", "003", true)]);

describe("totals", () => {
  it("counts passes, splits, means and wrong calls and leaves invalid runs out of the rate", () => {
    expect(first.totals).toEqual([
      { agent: "a", passed: 2, total: 3, pass_rate: 0.6667, ungraded: 0, invalid: 0, errors: 0, skill_loaded: 0, skill_runs: 0, by_split: { train: { passed: 1, total: 2 }, holdout: { passed: 1, total: 1 } }, mean_seconds: 10, mean_tokens: 100, wrong_calls: 2 },
      { agent: "b", passed: 1, total: 2, pass_rate: 0.5, ungraded: 0, invalid: 1, errors: 0, skill_loaded: 0, skill_runs: 0, by_split: { train: { passed: 0, total: 1 }, holdout: { passed: 1, total: 1 } }, mean_seconds: 10, mean_tokens: 100, wrong_calls: 4 },
    ]);
  });
});

describe("readme", () => {
  it("shows marks for pass, fail and invalid and lists failures", () => {
    const text = readme(first);
    expect(text).toContain("| 001 Check balance | ✓ | ✗ |");
    expect(text).toContain("| 002 Send money | ✗ | ⚠ |");
    expect(text).toContain("| a | m1 | 2/3 | 66.7% | 0 | 0 | 0 | 10 | 100 | 2 |");
    expect(text).toContain("- b 002: expect:balance[0], invalid: x");
    expect(text).toContain("- a: train 1/2, held out 1/1");
  });

  it("lists every invalid run by name with its reason", () => {
    const text = readme(first);
    expect(text).toContain("## Invalid runs\n\n1 run not scored. Each is listed with its reason.\n\n- b 002: x");
    expect(readme(second)).toContain("## Invalid runs\n\nNone.");
  });

  it("leaves ungraded and harness-error runs out of the pass rate and marks them", () => {
    const unsure = make("unsure", "2026-12-07T10:00:00.000Z", [row("a", "001", true), row("a", "002", false, { ungraded: true, checks: { "answer:judge[0]": false } }), { ...row("a", "001", false, { ungraded: true }), trial: 2 }, row("a", "003", false, { error: true, seconds: 0, tokens_in: 0, tokens_out: 0, checks: { harness: false } })], 2);
    expect(unsure.totals[0]).toMatchObject({ passed: 1, total: 1, pass_rate: 1, ungraded: 2, errors: 1, mean_seconds: 10 });
    const text = readme(unsure);
    expect(text).toContain("| 001 Check balance | 1/1 (+1 not counted) |");
    expect(text).toContain("| 003 Add bank | E |");
    expect(text).toContain("- a 003 t1 (harness error): harness");
    expect(text).toContain("| 002 Send money | ? |");
    expect(text).toContain("- a 002 t1 (ungraded): answer:judge[0]");
  });

  it("says how often the skill loaded and which failures ran without it", () => {
    const rows = [row("a", "001", true, { skill_loaded: true }), row("a", "002", false, { skill_loaded: false }), row("a", "003", false, { skill_loaded: true })];
    const text = readme({ ...make("skill", "2026-12-07T10:00:00.000Z", rows), skill: true });
    expect(text).toContain("- a: the skill loaded in 2 of 3 runs; 1 failure ran without it");
    expect(text).toContain("- a 002 (skill not loaded): expect:balance[0]");
  });

  it("shows n/k for several trials", () => {
    const many = make("many", "2026-12-07T10:00:00.000Z", [row("a", "001", true), { ...row("a", "001", false), trial: 2 }], 2);
    expect(readme(many)).toContain("| 001 Check balance | 1/2 |");
  });
});

describe("writeRun", () => {
  it("writes an empty feedback entry per case once and never overwrites it", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bench-results-"));
    const dir = writeRun(first, root);
    expect(fs.readdirSync(dir).sort()).toEqual(["README.md", "feedback.json", "results.json"]);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "feedback.json"), "utf8"))).toEqual({ "001": "", "002": "", "003": "" });
    fs.writeFileSync(path.join(dir, "feedback.json"), JSON.stringify({ "001": "asked twice before sending" }));
    writeRun(first, root);
    expect(loadResultsFile(dir).feedback).toEqual({ "001": "asked twice before sending" });
    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe("compare", () => {
  const off = make("off", "2026-12-07T10:00:00.000Z", [
    row("a", "001", true, { seconds: 10, tokens_in: 100, tokens_out: 0 }),
    row("a", "002", false, { score: 0, seconds: 20, tokens_in: 200, tokens_out: 0, checks: { "expect:balance[0]": false, "answer:judge[0]": false } }),
    row("a", "003", true, { seconds: 30, tokens_in: 300, tokens_out: 0, checks: { "expect:balance[0]": true, "answer:judge[0]": true, "expect:bank[0]": true } }),
  ]);
  const on = { ...make("on", "2026-12-08T10:00:00.000Z", [
    row("a", "001", true, { seconds: 20, tokens_in: 200, tokens_out: 0 }),
    row("a", "002", false, { score: 0.5, seconds: 20, tokens_in: 200, tokens_out: 0, checks: { "expect:balance[0]": true, "answer:judge[0]": false } }),
    row("a", "003", false, { score: 2 / 3, seconds: 20, tokens_in: 200, tokens_out: 0, checks: { "expect:balance[0]": true, "answer:judge[0]": true, "expect:bank[0]": false } }),
  ]), skill: true, skill_sha: "s1" };

  it("gives mean, stddev and delta per agent and sorts checks by what they show", () => {
    expect(benchmark(off, on)).toEqual({
      spread: "across cases",
      run_summary: {
        a: {
          a: { label: "off", skill_sha: null, cases_passed: "2/3", ungraded: 0, invalid: 0, errors: 0, pass_rate: { mean: 0.6667, stddev: 0.5774 }, time_seconds: { mean: 20, stddev: 10 }, tokens: { mean: 200, stddev: 100 } },
          b: { label: "on", skill_sha: "s1", cases_passed: "1/3", ungraded: 0, invalid: 0, errors: 0, pass_rate: { mean: 0.7222, stddev: 0.2546 }, time_seconds: { mean: 20, stddev: 0 }, tokens: { mean: 200, stddev: 0 } },
          delta: { pass_rate: 0.0556, time_seconds: 0, tokens: 0 },
          checks: { pass_both: ["001 answer:judge[0]", "001 expect:balance[0]", "003 answer:judge[0]", "003 expect:balance[0]"], fail_both: ["002 answer:judge[0]"], pass_only_b: ["002 expect:balance[0]"], fail_only_b: ["003 expect:bank[0]"] },
        },
      },
    });
  });

  it("uses per-trial pass rates when there are several trials", () => {
    const rows = [row("a", "001", true), { ...row("a", "001", false, { score: 0 }), trial: 2 }];
    expect(benchmark(make("x", "2026-12-07T10:00:00.000Z", rows, 2), make("y", "2026-12-07T10:00:00.000Z", rows, 2)).run_summary.a?.a.pass_rate).toEqual({ mean: 0.5, stddev: 0.7071 });
  });

  it.each([
    { name: "beerus version", change: { beerus_version: "0.5.0" }, message: "cannot compare: the runs used different Beerus versions (0.4.0, 0.5.0)" },
    { name: "trials", change: { trials: 3 }, message: "cannot compare: the runs have different trial counts (1, 3)" },
    { name: "case set", change: { cases: cases.slice(0, 2) }, message: "cannot compare: the runs cover different cases" },
    { name: "case content", change: { cases_sha: "c2" }, message: "cannot compare: the cases changed between the runs (c1, c2)" },
    { name: "case hash", change: { cases_sha: null }, message: "cannot compare: a run predates agent timing and case hashes; compare runs made since" },
    { name: "model", change: { agents: [{ id: "a", cli: "claude", model: "m9", agent_version: "1" }] }, message: "cannot compare: a ran m1 1 in A and m9 1 in B" },
  ])("refuses a different $name", ({ change, message }) => {
    expect(() => benchmark(off, { ...on, ...change })).toThrow(message);
  });

  it("prints a table, the check lists and non-empty feedback, and writes benchmark.json beside B", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-compare-"));
    const text = compare({ dir, results: off, feedback: { "002": "" } }, { dir, results: on, feedback: { "003": "never asked which bank" } });
    expect(JSON.parse(fs.readFileSync(path.join(dir, "benchmark.json"), "utf8"))).toEqual(benchmark(off, on));
    fs.rmSync(dir, { recursive: true, force: true });
    expect(text).toContain("- A skill: off; B skill: s1");
    expect(text).toContain("| Pass rate | 0.6667 ± 0.5774 | 0.7222 ± 0.2546 | +0.0556 |");
    expect(text).toContain("- Fail only with B (regressions): 003 expect:bank[0]");
    expect(text).toContain("- Pass in both (do not discriminate; remove or replace): 001 answer:judge[0], 001 expect:balance[0], 003 answer:judge[0], 003 expect:balance[0]");
    expect(text).toContain("| Not counted (ungraded, invalid, errors) | 0, 0, 0 | 0, 0, 0 | |");
    expect(text).toContain("- on 003: never asked which bank");
    expect(text).not.toContain("off 002");
  });
});
