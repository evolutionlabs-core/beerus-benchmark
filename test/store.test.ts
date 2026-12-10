import type pg from "pg";
import { describe, expect, it } from "vitest";
import { save } from "../harness/batch.js";
import { noNul } from "../harness/db.js";
import type { Grade } from "../grader/grade.js";
import type { RunRecord } from "../harness/runner.js";

describe("text for Postgres", () => {
  it("drops NUL characters everywhere", () => {
    const when = new Date(0);
    expect(noNul({ a: "x\u0000y", b: ["\u0000", 1, null], c: { "k\u0000": "v\u0000" }, d: when, e: true })).toEqual({ a: "xy", b: ["", 1, null], c: { k: "v" }, d: when, e: true });
  });
});

const record = { id: "b__022__claude-haiku__t1", batchId: "b", caseId: "022", agentId: "claude-haiku", trial: 1, skill: false, startedAt: new Date(0), endedAt: new Date(2000), exit: "ok", finalMessage: "", notes: [], skillLoaded: null, calls: [], trace: [], secrets: [], bindings: {}, collected: {} } as unknown as RunRecord;
const grade: Grade = { pass: true, score: 1, invalid: false, invalid_reason: null, ungraded: false, wrong_calls: 0, checks: [] };

function fakeDb(failures: number) {
  const seen: string[] = [];
  let left = failures;
  const db = {
    query: async (text: string) => {
      seen.push(text.split(" ")[0] as string);
      if (text.startsWith("INSERT INTO runs") && left-- > 0) throw new Error("unsupported Unicode escape sequence");
      return { rows: [] };
    },
  } as unknown as pg.Client;
  return { db, seen };
}

describe("storing a run", () => {
  it("keeps the batch going and records a harness error when a run cannot be stored", async () => {
    const { db } = fakeDb(1);
    const outcomes: Parameters<typeof save>[3] = [];
    const lines: string[] = [];
    await save(db, record, grade, outcomes, (l) => lines.push(l));
    expect(lines[0]).toBe("  store run b__022__claude-haiku__t1: unsupported Unicode escape sequence");
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ caseId: "022", broken: true });
    expect(outcomes[0]?.grade.pass).toBe(false);
  });

  it("still goes on when the harness error cannot be stored either", async () => {
    const { db } = fakeDb(2);
    const outcomes: Parameters<typeof save>[3] = [];
    const lines: string[] = [];
    await save(db, record, grade, outcomes, (l) => lines.push(l));
    expect(lines.filter((l) => l.startsWith("  store run"))).toHaveLength(2);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.broken).toBe(true);
  });

  it("stores a good run as it is", async () => {
    const { db } = fakeDb(0);
    const outcomes: Parameters<typeof save>[3] = [];
    await save(db, record, grade, outcomes, () => undefined);
    expect(outcomes[0]).toMatchObject({ broken: false, seconds: 2 });
  });
});
