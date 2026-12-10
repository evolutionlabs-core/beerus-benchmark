import type { Beerus } from "../../harness/beerus.js";
import type { Bindings, Before } from "../../harness/fixture.js";
import type { CollectCtx } from "./types.js";

export type AccountRow = { nuban: string; balance_minor: number; customer: string; name: string; status: string; tier: number; type: string };
export type CustomerRow = { id: string; name: string; status: string; bvn: string };

export function madeThisRun(before: Before | undefined, kind: keyof Before, bank: string, id: string): boolean {
  return !(before?.[kind][bank] ?? []).includes(id);
}

export type Selector = { account?: string; bank?: string; customer?: { bank: string; name: string } };

export async function accountsFor(ctx: CollectCtx, sel: Selector): Promise<{ bank: string; rows: AccountRow[] }> {
  if (sel.account !== undefined) {
    const bank = sel.bank as string;
    const rows = (await ctx.beerus.listAll<AccountRow>(["accounts", "--bank", bank])).filter((r) => r.nuban === sel.account);
    return { bank, rows };
  }
  const who = sel.customer as { bank: string; name: string };
  const customers = (await ctx.beerus.listAll<CustomerRow>(["customers", "--bank", who.bank])).filter((c) => c.name.toLowerCase() === who.name.toLowerCase() && madeThisRun(ctx.bindings.before, "customers", who.bank, c.id));
  const ids = new Set(customers.map((c) => c.id));
  const all = await ctx.beerus.listAll<AccountRow>(["accounts", "--bank", who.bank]);
  return { bank: who.bank, rows: all.filter((r) => ids.has(r.customer)) };
}

export function describeSelector(sel: Selector): string {
  return sel.account !== undefined ? `account ${sel.account} at ${sel.bank}` : `customer ${sel.customer?.name} at ${sel.customer?.bank}`;
}

export function balanceBefore(bindings: Bindings, nuban: string): number | undefined {
  for (const b of Object.values(bindings.refs)) {
    if (b.kind === "account" && b.value === nuban && typeof b.balance_before_minor === "number") return b.balance_before_minor;
  }
  return undefined;
}

export type BankRow = { id: string; name: string; phase: string; port: number; api_port: number; online_banking: string; database: string };

export async function bankRows(beerus: Beerus): Promise<BankRow[]> {
  return (await beerus.jsonPlain<{ data: BankRow[] }>(["bank", "list"])).data;
}

export async function businessApiOf(beerus: Beerus, bank: string): Promise<string> {
  const row = (await bankRows(beerus)).find((b) => b.id === bank);
  if (!row) throw new Error(`no bank ${bank}`);
  const host = new URL(row.online_banking).hostname;
  return `http://${host}:${row.api_port}/business/v1`;
}
