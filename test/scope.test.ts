import { describe, expect, it } from "vitest";
import { judgeNode, registry } from "../grader/checks/index.js";
import type { CollectCtx, GradeCtx } from "../grader/checks/types.js";
import type { Beerus } from "../harness/beerus.js";
import { snapshotBefore, type Before, type Bindings } from "../harness/fixture.js";

const rows: Record<string, unknown[]> = {
  "customers --bank bank-b": [
    { id: "cus_old", name: "Musa Bello", status: "active", bvn: "1" },
    { id: "cus_new", name: "Musa Bello", status: "active", bvn: "2" },
    { id: "cus_other", name: "Kemi Adeyemi", status: "active", bvn: "3" },
  ],
  "accounts --bank bank-b": [
    { nuban: "0000000001", customer: "cus_old", balance_minor: 2000000, status: "active", tier: 1 },
    { nuban: "0000000002", customer: "cus_new", balance_minor: 1000000, status: "active", tier: 1 },
  ],
  "statement 0000000001 --bank bank-b": [{ amount_minor: 1000000, narration: "a" }, { amount_minor: 1000000, narration: "b" }],
  "statement 0000000002 --bank bank-b": [{ amount_minor: 1000000, narration: "c" }],
  "business list --bank bank-a": [
    { id: "biz_old", name: "Paylite" },
    { id: "biz_new", name: "Paylite" },
    { id: "biz_other", name: "Paylite 016" },
  ],
};

const beerus = { listAll: async (args: string[]) => rows[args.join(" ")] ?? [] } as unknown as Beerus;

const before: Before = { customers: { "bank-b": ["cus_old", "cus_other"] }, businesses: { "bank-a": ["biz_old"] } };

const ctxOf = (b?: Before): CollectCtx => ({ beerus, workspace: "", stateDir: "", runDir: "", bindings: { before: b } as Bindings, messages: [] });
const g: GradeCtx = { bindings: {} as Bindings, calls: [], messages: [] };

async function verdictOf(type: string, args: unknown, b?: Before) {
  const data = await registry[type]?.collect?.(ctxOf(b), args);
  return judgeNode({ type, args, data }, g);
}

describe("checks look only at what this run made", () => {
  it.each([
    { name: "balance of the customer made now", type: "balance", args: { customer: { bank: "bank-b", name: "Musa Bello" }, naira: "10000.00" }, before, passed: true, evidence: "balance 10000.00, wanted 10000.00" },
    { name: "balance ignores the earlier run's customer", type: "balance", args: { customer: { bank: "bank-b", name: "Musa Bello" }, naira: "20000.00" }, before, passed: false, evidence: "balance 10000.00, wanted 20000.00" },
    { name: "statement counts only this run's lines", type: "statement_has", args: { customer: { bank: "bank-b", name: "Musa Bello" }, naira: "10000.00", count: 1 }, before, passed: true, evidence: "1 statement lines of 10000.00, wanted 1" },
    { name: "statement counts both runs without a snapshot", type: "statement_has", args: { customer: { bank: "bank-b", name: "Musa Bello" }, naira: "10000.00", count: 1 }, before: undefined, passed: false, evidence: "3 statement lines of 10000.00, wanted 1" },
    { name: "a customer made before this run is not found", type: "balance", args: { customer: { bank: "bank-b", name: "Kemi Adeyemi" }, naira: "0.00" }, before, passed: false, evidence: "no account found for customer Kemi Adeyemi at bank-b" },
    { name: "one business named Paylite", type: "business", args: { bank: "bank-a", name: "Paylite", count: 1 }, before, passed: true, evidence: "1 business(es) named Paylite" },
    { name: "two businesses named Paylite without a snapshot", type: "business", args: { bank: "bank-a", name: "Paylite", count: 1 }, before: undefined, passed: false, evidence: "2 businesses named Paylite, wanted 1" },
    { name: "an account by number is not scoped", type: "balance", args: { account: "0000000001", bank: "bank-b", naira: "20000.00" }, before, passed: true, evidence: "balance 20000.00, wanted 20000.00" },
  ])("$name", async ({ type, args, before: b, passed, evidence }) => {
    expect(await verdictOf(type, args, b)).toEqual({ passed, evidence });
  });
});

describe("snapshot before a run", () => {
  it("lists the customers and businesses of active banks only", async () => {
    const calls: string[] = [];
    const fake = {
      jsonPlain: async () => ({ data: [{ id: "bank-a", phase: "active" }, { id: "bank-b", phase: "suspended" }] }),
      listAll: async (args: string[]) => {
        calls.push(args.join(" "));
        return [{ id: args[0] === "customers" ? "cus_1" : "biz_1" }];
      },
    } as unknown as Beerus;
    expect(await snapshotBefore(fake)).toEqual({ customers: { "bank-a": ["cus_1"] }, businesses: { "bank-a": ["biz_1"] } });
    expect(calls).toEqual(["customers --bank bank-a", "business list --bank bank-a"]);
  });
});
