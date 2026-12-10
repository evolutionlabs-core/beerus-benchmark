import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { entryIssues } from "../grader/checks/specs.js";
import { inSplit, loadCase, loadCases, parseYaml, validateAll, selectIds } from "../harness/cases.js";
import { fixtureSchema, goldSchema, inputSchema, seconds } from "../harness/schema.js";

const casesDir = path.join(import.meta.dirname, "cases");

const input = { id: "015", title: "t", feature: "faults", group: "shared", split: "train", why: "w", timeout: "300s", turns: [{ say: "go" }, { say: "yes", when: "asked" }] };

describe("input.yml", () => {
  it.each([
    { name: "valid", value: input, message: undefined },
    { name: "id of two digits", value: { ...input, id: "15" }, message: "id is three digits" },
    { name: "unknown feature", value: { ...input, feature: "cooking" }, message: "Invalid option" },
    { name: "bad timeout", value: { ...input, timeout: "300" }, message: "use a duration such as 300s or 5m" },
    { name: "first turn with when", value: { ...input, turns: [{ say: "go", when: "asked" }] }, message: "the first turn cannot have when" },
    { name: "unknown key", value: { ...input, extra: 1 }, message: "Unrecognized key" },
  ])("$name", ({ value, message }) => {
    const r = inputSchema.safeParse(value);
    if (message === undefined) expect(r.success).toBe(true);
    else expect(r.success ? "" : r.error.issues.map((i) => i.message).join("|")).toContain(message);
  });

  it("converts durations", () => {
    expect([seconds("300s"), seconds("5m")]).toEqual([300, 300]);
  });
});

describe("fixture.yml and gold.yml", () => {
  it("fills defaults", () => {
    const f = fixtureSchema.parse({ customers: [{ ref: "ada", bank: "bank-a", name: "Ada", phone: "0803", dob: "1990-05-14", accounts: [{ ref: "ada.acct", type: "savings" }] }] });
    expect(f.stack).toBe("base");
    expect(f.customers[0]?.accounts[0]?.tier).toBe(1);
  });

  it("keeps leading zeros of unquoted phones and ids", () => {
    expect(parseYaml("phone: 08031234567\nid: 007\nn: 12\n")).toEqual({ phone: "08031234567", id: "007", n: 12 });
  });

  it.each([
    { name: "transfer needs one target", value: { transfers: [{ from: "a", amount: 1 }] }, message: "give exactly one of to or to_virtual" },
    { name: "bad stack", value: { stack: "up" }, message: "Invalid option" },
    { name: "no_retry_for without a late receiver", value: { receiver: { port: 4000, no_retry_for: "300s" } }, message: "no_retry_for needs start_after_fixture" },
    { name: "no_retry_for with a bad duration", value: { receiver: { port: 4000, start_after_fixture: true, no_retry_for: "5" } }, message: "use a duration such as 300s or 5m" },
  ])("fixture rejects $name", ({ value, message }) => {
    const r = fixtureSchema.safeParse(value);
    expect(r.success ? "" : r.error.issues.map((i) => i.message).join("|")).toContain(message);
  });

  it.each([
    { name: "valid", gold: { answer: "a", expect: [{ balance: { account: "@a", bank: "bank-a", naira: "1.00" } }] }, message: undefined },
    { name: "unknown check", gold: { answer: "a", expect: [{ fly: {} }] }, message: "unknown check type fly" },
    { name: "two checks in one entry", gold: { answer: "a", expect: [{ no_call: "x", asked: true }] }, message: "a check has exactly one type" },
    { name: "missing bank", gold: { answer: "a", expect: [{ balance: { account: "@a", naira: "1" } }] }, message: "give exactly one of account (with bank) or customer {bank, name}" },
    { name: "action with two verbs", gold: { answer: "a", actions: [{ run: "x", ask: true }] }, message: "an action has exactly one of run, stop_up or ask" },
  ])("gold $name", ({ gold, message }) => {
    const r = goldSchema.safeParse(gold);
    if (message === undefined) expect(r.success).toBe(true);
    else expect(r.success ? "" : r.error.issues.map((i) => i.message).join("|")).toContain(message);
  });
});

describe("check arguments", () => {
  it.each([
    { entry: { balance: { account: "@a", bank: "b", min_naira: 5 } }, issues: [] },
    { entry: { balance: { account: "@a", bank: "b", naira: 5, min_naira: 5 } }, issues: ["balance: value give exactly one of naira or min_naira"] },
    { entry: { account_tier: { account: "@a", bank: "b" } }, issues: ["account_tier: value give exactly one of tier or one_of"] },
    { entry: { webhook_delivered: { count_min: 1 } }, issues: ["webhook_delivered: value give receiver (a port) or bank"] },
    { entry: { any: [[{ asked: true }], [{ fault_count: { bank: "b", equals: 0 } }]] }, issues: [] },
    { entry: { any: [[{ asked: false }]] }, issues: ["asked: value Invalid input: expected true"] },
    { entry: { env_key: { name: "X", works_at: "bank-a", equals: "y" } }, issues: ["env_key: value give at most one of equals, works_at, equals_bank_signing_key"] },
  ])("$entry", ({ entry, issues }) => {
    expect(entryIssues(entry)).toEqual(issues);
  });
});

describe("case folders", () => {
  it("validates the sample cases", () => {
    expect(validateAll(casesDir)).toEqual({ ok: ["015", "027"], errors: [] });
  });

  it.each([
    { split: undefined, want: ["015", "027"] },
    { split: "train", want: ["015"] },
    { split: "holdout", want: ["027"] },
  ])("picks cases by split $split", ({ split, want }) => {
    expect(inSplit(loadCases(casesDir), split).map((c) => c.id)).toEqual(want);
  });

  it("refuses an unknown split", () => {
    expect(() => inSplit(loadCases(casesDir), "test")).toThrow("--split must be train or holdout, not test");
  });

  it("rejects a ref that the fixture never declares", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-case-"));
    const caseDir = path.join(dir, "015");
    fs.cpSync(path.join(casesDir, "015"), caseDir, { recursive: true });
    const file = path.join(caseDir, "input.yml");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("@tunde.acct", "@nobody.acct"));
    expect(() => loadCase(caseDir)).toThrow("015: turns.0.say: @nobody.acct is not declared in fixture.yml");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("selects case ids", () => {
    const all = ["001", "002", "003", "015", "027"];
    expect([selectIds(undefined, all), selectIds("002-015", all), selectIds("001,027", all)]).toEqual([all, ["002", "003", "015"], ["001", "027"]]);
    expect(() => selectIds("099", all)).toThrow("no case 099");
    expect(() => selectIds("abc", all)).toThrow("bad case selector abc; use 015, 001-030 or a comma list");
  });
});
