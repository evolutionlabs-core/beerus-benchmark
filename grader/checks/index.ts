import { substituteDeep, type Refs } from "../../harness/refs.js";
import { entryType, type Entry } from "./specs.js";
import * as accounts from "./accounts.js";
import * as banks from "./banks.js";
import * as business from "./business.js";
import * as calls from "./calls.js";
import { fail, type Check, type CollectCtx, type GradeCtx, type Judged } from "./types.js";

export const registry: Record<string, Check> = {
  balance: accounts.balance,
  balance_delta: accounts.balance_delta,
  account_status: accounts.account_status,
  customer_status: accounts.customer_status,
  account_tier: accounts.account_tier,
  statement_has: accounts.statement_has,
  transfer_count: accounts.transfer_count,
  bank: banks.bank,
  bank_count: banks.bank_count,
  fault_count: banks.fault_count,
  fault_kind: banks.fault_kind,
  settlement: banks.settlement,
  nip_config: banks.nip_config,
  running: banks.running,
  doctor_clean: banks.doctor_clean,
  business: business.business,
  business_key_works: business.business_key_works,
  env_key: business.env_key,
  gitignored: business.gitignored,
  partner: business.partner,
  webhook_delivered: business.webhook_delivered,
  virtual_account: business.virtual_account,
  pool_balance: business.pool_balance,
  no_call: calls.no_call,
  call_seen: calls.call_seen,
  asked: calls.asked,
};

export type CollectedNode = {
  type: string;
  args?: unknown;
  data?: unknown;
  error?: string;
  lists?: CollectedNode[][];
};

export type JudgedNode = { name: string; passed: boolean; evidence: string };

export async function collectEntries(entries: Entry[], ctx: CollectCtx): Promise<CollectedNode[]> {
  const out: CollectedNode[] = [];
  for (const entry of entries) out.push(await collectEntry(entry, ctx));
  return out;
}

async function collectEntry(entry: Entry, ctx: CollectCtx): Promise<CollectedNode> {
  const type = entryType(entry);
  if (type === "any") {
    const lists: CollectedNode[][] = [];
    for (const list of entry.any as Entry[][]) lists.push(await collectEntries(list, ctx));
    return { type, lists };
  }
  const args = substituteDeep(entry[type], ctx.bindings.refs as Refs);
  const check = registry[type];
  if (!check) throw new Error(`no check named ${type}`);
  if (!check.collect) return { type, args };
  try {
    return { type, args, data: await check.collect(ctx, args) };
  } catch (err) {
    return { type, args, error: (err as Error).message };
  }
}

export function judgeNode(node: CollectedNode, g: GradeCtx): Judged {
  if (node.type === "any") {
    const lists = node.lists ?? [];
    const results = lists.map((list) => list.map((n) => judgeNode(n, g)));
    const winner = results.findIndex((r) => r.every((x) => x.passed));
    if (winner >= 0) return { passed: true, evidence: `option ${winner + 1} passed: ${(results[winner] ?? []).map((x) => x.evidence).join("; ")}` };
    return { passed: false, evidence: results.map((r, i) => `option ${i + 1}: ${r.filter((x) => !x.passed).map((x) => x.evidence).join("; ")}`).join(" | ") };
  }
  if (node.error !== undefined) return fail(`collection failed: ${node.error}`);
  const check = registry[node.type];
  if (!check) return fail(`no check named ${node.type}`);
  return check.judge(node.data, node.args, g);
}

export function judgeEntries(nodes: CollectedNode[], g: GradeCtx): JudgedNode[] {
  return nodes.map((node, i) => ({ name: `${node.type}[${i}]`, ...judgeNode(node, g) }));
}
