import { describe, expect, it } from "vitest";
import type { TraceRow } from "../harness/agents/types.js";
import { decided, loadQueries, summarise, type QueryResult } from "../harness/trigger.js";

const tool = (name: string, input: unknown): TraceRow => ({ type: "tool_call", tool: name, input });

describe("trigger", () => {
  it("keeps 10 positives and 10 near misses, split 6+6 train and 4+4 validation", () => {
    const count = (split: string, should: boolean) => loadQueries().filter((q) => q.split === split && q.should_trigger === should).length;
    expect([count("train", true), count("train", false), count("validation", true), count("validation", false)]).toEqual([6, 6, 4, 4]);
  });

  it.each([
    { name: "the skill is loaded", rows: [tool("Skill", { skill: "beerus" })], want: true },
    { name: "a beerus call", rows: [tool("Bash", { command: "beerus get banks" })], want: true },
    { name: "a file write", rows: [tool("Write", { file_path: "a.ts" })], want: true },
    { name: "only looking around", rows: [tool("Bash", { command: "ls -la" }), tool("Read", { file_path: "package.json" })], want: false },
  ])("decides once $name", ({ rows, want }) => {
    expect(decided(rows)).toBe(want);
  });

  it("counts passes per agent and split", () => {
    const r = (split: "train" | "validation", passed: boolean): QueryResult => ({ query: "q", should_trigger: true, split, agent: "a", triggers: 0, runs: 3, trigger_rate: 0, passed });
    expect(summarise([r("train", true), r("train", false), r("validation", true)])).toEqual({ a: { train: { passed: 1, total: 2 }, validation: { passed: 1, total: 1 } } });
  });
});
