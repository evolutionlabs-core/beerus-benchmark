import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { barChart, lineChart } from "../harness/charts.js";
import { compare } from "../harness/compare.js";
import { historyRows, readme, readRuns, rebuildHistory, resultsEnd, resultsStart, writeRun } from "../harness/report.js";
import { buildResults, type CaseInfo, type ResultRow, type Results } from "../harness/results.js";

const cases: CaseInfo[] = [
  { id: "001", title: "Check balance", feature: "banking" },
  { id: "002", title: "Send money", feature: "banking" },
  { id: "003", title: "Add bank", feature: "banks" },
];

const row = (agent: string, c: string, pass: boolean, over: Partial<ResultRow> = {}): ResultRow => ({ agent, case: c, trial: 1, pass, score: pass ? 1 : 0.5, invalid: false, invalid_reason: null, seconds: 10, tokens_in: 60, tokens_out: 40, wrong_calls: pass ? 0 : 2, extra_calls: 0, failed_checks: pass ? [] : ["expect:balance[0]"], ...over });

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
    trials,
    agents: [
      { id: "a", cli: "claude", model: "m1", agent_version: "1" },
      { id: "b", cli: "codex", model: "m2", agent_version: "2" },
    ],
    cases,
    results: rows,
  });
}

const first = make("first run", "2026-12-07T10:00:00.000Z", [row("a", "001", true), row("a", "002", false), row("a", "003", true), row("b", "001", false), row("b", "002", false, { invalid: true, invalid_reason: "x", failed_checks: ["expect:balance[0]", "invalid: x"] }), row("b", "003", true)]);
const second = make("second run", "2026-12-08T09:30:00.000Z", [row("a", "001", true), row("a", "002", true), row("a", "003", false), row("b", "001", true), row("b", "002", false), row("b", "003", true)]);

describe("totals", () => {
  it("counts passes, features, means and wrong calls", () => {
    expect(first.totals).toEqual([
      { agent: "a", passed: 2, total: 3, pass_rate: 0.6667, by_feature: { banking: { passed: 1, total: 2 }, banks: { passed: 1, total: 1 } }, mean_seconds: 10, mean_tokens: 100, wrong_calls: 2 },
      { agent: "b", passed: 1, total: 3, pass_rate: 0.3333, by_feature: { banking: { passed: 0, total: 2 }, banks: { passed: 1, total: 1 } }, mean_seconds: 10, mean_tokens: 100, wrong_calls: 4 },
    ]);
  });
});

describe("charts", () => {
  it("draws one bar per agent per feature with the label in the title", () => {
    const svg = barChart(first);
    expect(svg.match(/class="bar"/g)).toHaveLength(4);
    expect(svg).toContain("first run · 2026-12-07 · Beerus 0.4.0");
    expect(svg).toContain("#257de0");
    expect(svg).toContain("#f47230");
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg.trim().endsWith("</svg>")).toBe(true);
    expect((svg.match(/<(\w+)[ >]/g) ?? []).length).toBeGreaterThan(10);
  });

  it("draws one line per agent and a dot per run", () => {
    const svg = lineChart(historyRows([{ results: first }, { results: second }]));
    expect(svg.match(/class="line"/g)).toHaveLength(2);
    expect(svg.match(/class="dot"/g)).toHaveLength(4);
    expect(svg).toContain("stroke-dasharray");
    expect(svg).toContain("second run");
  });

  it("escapes labels", () => {
    expect(barChart(make("a<b & c", "2026-12-07T10:00:00.000Z", [row("a", "001", true)]))).toContain("a&lt;b &amp; c");
  });
});

describe("readme", () => {
  it("shows marks for pass, fail and invalid and lists failures", () => {
    const text = readme(first);
    expect(text).toContain("| 001 Check balance | ✓ | ✗ |");
    expect(text).toContain("| 002 Send money | ✗ | ⚠ |");
    expect(text).toContain("![chart](chart.svg)");
    expect(text).toContain("| a | m1 | 2/3 | 66.7% | 10 | 100 | 2 |");
    expect(text).toContain("- b 002: expect:balance[0], invalid: x");
  });

  it("shows n/k for several trials", () => {
    const many = make("many", "2026-12-07T10:00:00.000Z", [row("a", "001", true), { ...row("a", "001", false), trial: 2 }], 2);
    expect(readme(many)).toContain("| 001 Check balance | 1/2 |");
  });
});

describe("history", () => {
  it("is rebuilt from every run folder and the readme section is replaced in place", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-results-"));
    const root = path.join(dir, "results");
    const file = path.join(dir, "README.md");
    fs.writeFileSync(file, `# Mine\n\nintro\n\n${resultsStart}\nold\n${resultsEnd}\n\nfooter\n`);
    writeRun(second, root);
    writeRun(first, root);
    writeRun({ ...first, kind: "oracle", label: "oracle" }, root);
    rebuildHistory(root, file);
    rebuildHistory(root, file);
    expect(readRuns(root).map((r) => r.folder)).toEqual(["2026-12-07T1000-first-run", "2026-12-08T0930-second-run"]);
    expect(JSON.parse(fs.readFileSync(path.join(root, "history.json"), "utf8"))).toEqual([
      { date: "2026-12-07", label: "first run", agent: "a", pass_rate: 0.6667, passed: 2, total: 3 },
      { date: "2026-12-07", label: "first run", agent: "b", pass_rate: 0.3333, passed: 1, total: 3 },
      { date: "2026-12-08", label: "second run", agent: "a", pass_rate: 0.6667, passed: 2, total: 3 },
      { date: "2026-12-08", label: "second run", agent: "b", pass_rate: 0.6667, passed: 2, total: 3 },
    ]);
    expect(fs.existsSync(path.join(root, "history.svg"))).toBe(true);
    const text = fs.readFileSync(file, "utf8");
    expect(text.startsWith("# Mine\n\nintro\n\n")).toBe(true);
    expect(text.endsWith("\n\nfooter\n")).toBe(true);
    expect(text.split(resultsStart)).toHaveLength(2);
    expect(text.indexOf("results/2026-12-08T0930-second-run/")).toBeLessThan(text.indexOf("results/2026-12-07T1000-first-run/"));
    expect(text).not.toContain("old\n");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("creates a readme when none exists", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-results-"));
    writeRun(first, path.join(dir, "results"));
    rebuildHistory(path.join(dir, "results"), path.join(dir, "README.md"));
    const text = fs.readFileSync(path.join(dir, "README.md"), "utf8");
    expect(text).toContain("npm run bench -- run --agents");
    expect(text).toContain("[CASES.md](CASES.md)");
    expect(text).toContain(resultsStart);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("compare", () => {
  it("lists cases that changed and the totals", () => {
    expect(compare(first, second, false)).toBe(
      ["a", "  fail -> pass: 002", "  pass -> fail: 003", "  totals: 2/3 (66.7%) -> 2/3 (66.7%)", "b", "  fail -> pass: 001", "  pass -> fail: none", "  totals: 1/3 (33.3%) -> 2/3 (66.7%)"].join("\n"),
    );
  });

  it("prints markdown", () => {
    expect(compare(first, second, true)).toContain("## b\n\nTotals: 1/3 (33.3%) → 2/3 (66.7%)\n\n- fail → pass: 001\n- pass → fail: none");
  });
});
