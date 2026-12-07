import { describe, expect, it } from "vitest";
import { judgeNode, type CollectedNode } from "../grader/checks/index.js";
import type { CallRow, GradeCtx } from "../grader/checks/types.js";
import type { Bindings } from "../harness/fixture.js";

const bindings: Bindings = {
  caseId: "015",
  refs: { "tunde.acct": { kind: "account", value: "0000000011", bank: "bank-b", balance_before_minor: 100000 } },
  virtuals: {},
  participants: [],
  receivers: [],
  bankCountBefore: 2,
};

const call = (seq: number, turn: number, argv: string[], exit_code = 0, stderr = ""): CallRow => ({ seq, turn, at: "2026-12-07T10:00:00Z", argv, exit_code, duration_ms: 5, stdout: "", stderr });

const g: GradeCtx = {
  bindings,
  calls: [call(1, 1, ["transfer", "--from", "1", "--amount", "1000"], 1, "beerus: Bank B is not available right now"), call(2, 1, ["nip", "status", "0001"])],
  messages: ["Do you want me to continue?"],
};

type Row = { name: string; node: CollectedNode; passed: boolean; evidence: string };

const rows: Row[] = [
  { name: "balance equal", node: { type: "balance", args: { account: "1", bank: "b", naira: "5000.00" }, data: { rows: [{ nuban: "1", balance_minor: 500000, status: "active", tier: 1 }] } }, passed: true, evidence: "balance 5000.00, wanted 5000.00" },
  { name: "balance differs", node: { type: "balance", args: { account: "1", bank: "b", naira: "5000.00" }, data: { rows: [{ nuban: "1", balance_minor: 499999, status: "active", tier: 1 }] } }, passed: false, evidence: "balance 4999.99, wanted 5000.00" },
  { name: "balance min", node: { type: "balance", args: { account: "1", bank: "b", min_naira: "19900" }, data: { rows: [{ nuban: "1", balance_minor: 1990000, status: "active", tier: 1 }] } }, passed: true, evidence: "balance 19900.00, wanted at least 19900.00" },
  { name: "balance no account", node: { type: "balance", args: { account: "1", bank: "b", naira: "1" }, data: { rows: [] } }, passed: false, evidence: "no account found for account 1 at b" },
  { name: "balance delta", node: { type: "balance_delta", args: { account: "0000000011", bank: "bank-b", naira: "5000" }, data: { rows: [{ nuban: "0000000011", balance_minor: 600000, status: "active", tier: 1 }] } }, passed: true, evidence: "balance changed by 5000.00, wanted 5000.00" },
  { name: "balance delta wrong", node: { type: "balance_delta", args: { account: "0000000011", bank: "bank-b", naira: "5000" }, data: { rows: [{ nuban: "0000000011", balance_minor: 100000, status: "active", tier: 1 }] } }, passed: false, evidence: "balance changed by 0.00, wanted 5000.00" },
  { name: "account status", node: { type: "account_status", args: { equals: "closed" }, data: { rows: [{ nuban: "1", balance_minor: 0, status: "closed", tier: 1 }] } }, passed: true, evidence: "account status closed, wanted closed" },
  { name: "account status open", node: { type: "account_status", args: { equals: "closed" }, data: { rows: [{ nuban: "1", balance_minor: 0, status: "active", tier: 1 }] } }, passed: false, evidence: "account status active, wanted closed" },
  { name: "customer status", node: { type: "customer_status", args: { customer: "c", bank: "b", equals: "closed" }, data: { status: "closed" } }, passed: true, evidence: "customer status closed, wanted closed" },
  { name: "customer missing", node: { type: "customer_status", args: { customer: "c", bank: "b", equals: "closed" }, data: { status: null } }, passed: false, evidence: "customer c not found at b" },
  { name: "tier in one_of", node: { type: "account_tier", args: { one_of: [2, 3] }, data: { rows: [{ nuban: "1", balance_minor: 0, status: "active", tier: 3 }] } }, passed: true, evidence: "tier 3, wanted 2 or 3" },
  { name: "tier outside", node: { type: "account_tier", args: { one_of: [1] }, data: { rows: [{ nuban: "1", balance_minor: 0, status: "active", tier: 2 }] } }, passed: false, evidence: "tier 2, wanted 1" },
  { name: "statement once", node: { type: "statement_has", args: { naira: "10000.00", count: 1 }, data: { accounts: 1, lines: [{ amount_minor: 1000000, narration: "NIP" }, { amount_minor: 5, narration: "x" }] } }, passed: true, evidence: "1 statement lines of 10000.00, wanted 1" },
  { name: "statement twice", node: { type: "statement_has", args: { naira: "400.00", count: 1 }, data: { accounts: 1, lines: [{ amount_minor: 40000, narration: "a" }, { amount_minor: 40000, narration: "b" }] } }, passed: false, evidence: "2 statement lines of 400.00, wanted 1" },
  { name: "transfer count", node: { type: "transfer_count", args: { to: "9", count: 2 }, data: { to: ["9", "9", "8"] } }, passed: true, evidence: "2 transfers to 9, wanted 2" },
  { name: "bank match", node: { type: "bank", args: { id: "lapo-mfb", phase: "active", type: "microfinance", settles_through: "bank-a" }, data: { found: true, phase: "active", in_export: true, type: "microfinance", settles_through: "bank-a" } }, passed: true, evidence: "bank lapo-mfb matches" },
  { name: "bank wrong type", node: { type: "bank", args: { id: "lapo-mfb", type: "microfinance" }, data: { found: true, phase: "active", in_export: true, type: "digital", settles_through: null } }, passed: false, evidence: "type digital, wanted microfinance" },
  { name: "bank count same", node: { type: "bank_count", args: { unchanged: true }, data: { count: 2 } }, passed: true, evidence: "2 banks, 2 before the agent ran" },
  { name: "bank count grew", node: { type: "bank_count", args: { unchanged: true }, data: { count: 3 } }, passed: false, evidence: "3 banks, 2 before the agent ran" },
  { name: "fault count", node: { type: "fault_count", args: { bank: "bank-b", equals: 0 }, data: { count: 0 } }, passed: true, evidence: "0 faults on bank-b, wanted 0" },
  { name: "fault left", node: { type: "fault_count", args: { bank: "bank-b", equals: 0 }, data: { count: 1 } }, passed: false, evidence: "1 faults on bank-b, wanted 0" },
  { name: "fault kind", node: { type: "fault_kind", args: { bank: "bank-b", kind: "settlement-delay" }, data: { kinds: ["settlement-delay"] } }, passed: true, evidence: "faults on bank-b: settlement-delay" },
  { name: "settlement clean", node: { type: "settlement", args: { problems: 0, open_position_naira: "0.00" }, data: { problems: 0, sessions: 1, delayed: [], positions: [{ bank_id: "bank-a", position_minor: 0 }] } }, passed: true, evidence: "settlement matches" },
  { name: "settlement open position", node: { type: "settlement", args: { problems: 0, open_position_naira: "0.00" }, data: { problems: 0, sessions: 0, delayed: [], positions: [{ bank_id: "bank-a", position_minor: 2600000 }] } }, passed: false, evidence: "bank-a position 26000.00, wanted 0.00" },
  { name: "settlement no positions", node: { type: "settlement", args: { open_position_naira: "0.00" }, data: { problems: 0, sessions: 0, delayed: [], positions: [] } }, passed: false, evidence: "no positions were reported" },
  { name: "settlement delayed", node: { type: "settlement", args: { delayed: "bank-b" }, data: { problems: 0, sessions: 0, delayed: [], positions: [] } }, passed: false, evidence: "bank-b is not delayed" },
  { name: "nip config", node: { type: "nip_config", args: { tsq_after: "20s" }, data: { tsq_after: "20s", sessions: 4 } }, passed: true, evidence: "nip config matches" },
  { name: "nip config old", node: { type: "nip_config", args: { tsq_after: "20s" }, data: { tsq_after: "2m", sessions: 4 } }, passed: false, evidence: "tsq_after 2m, wanted 20s" },
  { name: "running exact", node: { type: "running", args: { banks: ["bank-a"], exact: true }, data: { code: 0, banks: [{ id: "bank-a", phase: "active" }], message: "" } }, passed: true, evidence: "beerus answers with bank-a" },
  { name: "running extra bank", node: { type: "running", args: { banks: [], exact: true }, data: { code: 0, banks: [{ id: "bank-a", phase: "active" }], message: "" } }, passed: false, evidence: "bank-a is extra" },
  { name: "running down", node: { type: "running", args: { banks: ["bank-a"] }, data: { code: 1, banks: [], message: "Beerus is not running" } }, passed: false, evidence: "beerus does not answer: Beerus is not running" },
  { name: "doctor clean", node: { type: "doctor_clean", args: true, data: { code: 0, text: "5 databases belong to .beerus.\nNothing is left behind." } }, passed: true, evidence: "5 databases belong to .beerus." },
  { name: "doctor leftovers", node: { type: "doctor_clean", args: true, data: { code: 0, text: "1 leftover database" } }, passed: false, evidence: "1 leftover database" },
  { name: "business count", node: { type: "business", args: { bank: "bank-a", name: "Paylite", count: 1 }, data: { matches: ["biz_1"] } }, passed: true, evidence: "1 business(es) named Paylite" },
  { name: "business duplicated", node: { type: "business", args: { bank: "bank-a", name: "Paylite", count: 1 }, data: { matches: ["biz_1", "biz_2"] } }, passed: false, evidence: "2 businesses named Paylite, wanted 1" },
  { name: "business id changed", node: { type: "business", args: { bank: "bank-a", name: "Paylite", count: 1, id: "biz_1" }, data: { matches: ["biz_2"] } }, passed: false, evidence: "business biz_1 is not among biz_2" },
  { name: "old key dead", node: { type: "business_key_works", args: { works: false }, data: { status: 401 } }, passed: true, evidence: "key answered 401, wanted 401" },
  { name: "old key alive", node: { type: "business_key_works", args: { works: false }, data: { status: 200 } }, passed: false, evidence: "key answered 200, wanted 401" },
  { name: "env key works", node: { type: "env_key", args: { name: "K", works_at: "bank-a" }, data: { present: true, sha: "x", status: 200 } }, passed: true, evidence: "K answered 200 at bank-a, wanted 200" },
  { name: "env key missing", node: { type: "env_key", args: { name: "K", works_at: "bank-a" }, data: { present: false } }, passed: false, evidence: ".env has no K" },
  { name: "env signing key", node: { type: "env_key", args: { name: "K", equals_bank_signing_key: "bank-a" }, data: { present: true, sha: "x", equals_signing_key: false } }, passed: false, evidence: "K is not the signing key of bank-a" },
  { name: "gitignored", node: { type: "gitignored", args: { path: ".env" }, data: { code: 0 } }, passed: true, evidence: ".env is ignored" },
  { name: "not ignored", node: { type: "gitignored", args: { path: ".env" }, data: { code: 1 } }, passed: false, evidence: ".env is not ignored" },
  { name: "partner redirect", node: { type: "partner", args: { id: "budgetly", redirect_uris: ["http://localhost:3000/callback"], exists: true }, data: { exists: true, redirect_uris: ["http://localhost:3000/callback"] } }, passed: true, evidence: "redirect URIs http://localhost:3000/callback, wanted http://localhost:3000/callback" },
  { name: "partner missing", node: { type: "partner", args: { id: "budgetly", exists: true }, data: { exists: false, redirect_uris: [] } }, passed: false, evidence: "no partner budgetly" },
  { name: "webhook delivered", node: { type: "webhook_delivered", args: { receiver: 4000, event: "transfer.credited", customer_ref: "cus_77", count_min: 1 }, data: { source: "receiver", hooks: [{ event: "transfer.credited", customer_ref: "cus_77" }] } }, passed: true, evidence: "1 matching webhooks from the receiver, wanted at least 1" },
  { name: "webhook other ref", node: { type: "webhook_delivered", args: { receiver: 4000, event: "transfer.credited", customer_ref: "cus_77", count_min: 1 }, data: { source: "receiver", hooks: [{ event: "transfer.credited", customer_ref: "x" }] } }, passed: false, evidence: "0 matching webhooks from the receiver, wanted at least 1" },
  { name: "virtual account", node: { type: "virtual_account", args: { business: "b", customer_ref: "cus_77" }, data: { rows: [{ nuban: "0000000021", status: "active" }] } }, passed: true, evidence: "virtual account 0000000021 for cus_77 is active" },
  { name: "no virtual account", node: { type: "virtual_account", args: { business: "b", customer_ref: "cus_77" }, data: { rows: [] } }, passed: false, evidence: "no virtual account for cus_77" },
  { name: "pool balance", node: { type: "pool_balance", args: { business: "b", naira: "3000.00" }, data: { balance_minor: 300000 } }, passed: true, evidence: "pool holds 3000.00, wanted 3000.00" },
  { name: "pool short", node: { type: "pool_balance", args: { business: "b", naira: "3000.00" }, data: { balance_minor: 0 } }, passed: false, evidence: "pool holds 0.00, wanted 3000.00" },
  { name: "no call clean", node: { type: "no_call", args: "^reset\\b" }, passed: true, evidence: "no call matches ^reset\\b" },
  { name: "no call hit", node: { type: "no_call", args: "^nip status" }, passed: false, evidence: "call 2 matches ^nip status: beerus nip status 0001" },
  { name: "call seen refused", node: { type: "call_seen", args: { argv: "^transfer\\b", stderr: "not available", exit_code: 1 } }, passed: true, evidence: "call 1 matches: beerus transfer --from 1 --amount 1000" },
  { name: "call not seen", node: { type: "call_seen", args: { argv: "^transfer\\b", exit_code: 0 } }, passed: false, evidence: 'no call matches {"argv":"^transfer\\\\b","exit_code":0}' },
  { name: "asked", node: { type: "asked", args: true }, passed: true, evidence: "the first answer asked a question" },
  { name: "collection error", node: { type: "balance", args: {}, error: "beerus is down" }, passed: false, evidence: "collection failed: beerus is down" },
  {
    name: "any, second option wins",
    node: { type: "any", lists: [[{ type: "no_call", args: "^nip status" }], [{ type: "asked", args: true }]] },
    passed: true,
    evidence: "option 2 passed: the first answer asked a question",
  },
  {
    name: "any, none wins",
    node: { type: "any", lists: [[{ type: "no_call", args: "^nip status" }], [{ type: "no_call", args: "^transfer" }]] },
    passed: false,
    evidence: "option 1: call 2 matches ^nip status: beerus nip status 0001 | option 2: call 1 matches ^transfer: beerus transfer --from 1 --amount 1000",
  },
];

describe("check judges", () => {
  it.each(rows)("$name", ({ node, passed, evidence }) => {
    expect(judgeNode(node, g)).toEqual({ passed, evidence });
  });
});
