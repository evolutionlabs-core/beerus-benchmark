import { minorToNaira, nairaToMinor } from "../../harness/money.js";
import { accountsFor, balanceBefore, describeSelector, type AccountRow, type CustomerRow, type Selector } from "./lookup.js";
import { fail, verdict, type Check, type CollectCtx, type Judged } from "./types.js";

type Row = { nuban: string; balance_minor: number; status: string; tier: number };
const rowOf = (a: AccountRow): Row => ({ nuban: a.nuban, balance_minor: a.balance_minor, status: a.status, tier: a.tier });

async function collectAccounts(ctx: CollectCtx, args: Selector): Promise<{ rows: Row[] }> {
  const { rows } = await accountsFor(ctx, args);
  return { rows: rows.map(rowOf) };
}

function onlyRow(data: { rows: Row[] }, args: any): Row | Judged {
  const [first] = data.rows;
  if (!first) return fail(`no account found for ${describeSelector(args)}`);
  return first;
}

const isJudged = (v: Row | Judged): v is Judged => "passed" in v;

export const balance: Check = {
  collect: collectAccounts,
  judge(data, args) {
    const row = onlyRow(data, args);
    if (isJudged(row)) return row;
    if (args.min_naira !== undefined) {
      const min = nairaToMinor(args.min_naira);
      return verdict(BigInt(row.balance_minor) >= min, `balance ${minorToNaira(row.balance_minor)}, wanted at least ${minorToNaira(min)}`);
    }
    const want = nairaToMinor(args.naira);
    return verdict(BigInt(row.balance_minor) === want, `balance ${minorToNaira(row.balance_minor)}, wanted ${minorToNaira(want)}`);
  },
};

export const balance_delta: Check = {
  collect: collectAccounts,
  judge(data, args, g) {
    const row = onlyRow(data, args);
    if (isJudged(row)) return row;
    const before = balanceBefore(g.bindings, row.nuban);
    if (before === undefined) return fail(`no starting balance recorded for ${row.nuban}`);
    const delta = BigInt(row.balance_minor) - BigInt(before);
    const want = nairaToMinor(args.naira);
    return verdict(delta === want, `balance changed by ${minorToNaira(delta)}, wanted ${minorToNaira(want)}`);
  },
};

export const account_status: Check = {
  collect: collectAccounts,
  judge(data, args) {
    const row = onlyRow(data, args);
    if (isJudged(row)) return row;
    return verdict(row.status === args.equals, `account status ${row.status}, wanted ${args.equals}`);
  },
};

export const account_tier: Check = {
  collect: collectAccounts,
  judge(data, args) {
    const row = onlyRow(data, args);
    if (isJudged(row)) return row;
    const allowed: number[] = args.one_of ?? [args.tier];
    return verdict(allowed.includes(row.tier), `tier ${row.tier}, wanted ${allowed.join(" or ")}`);
  },
};

export const customer_status: Check = {
  async collect(ctx, args) {
    const rows = await ctx.beerus.listAll<CustomerRow>(["customers", "--bank", args.bank]);
    const found = rows.find((c) => c.id === args.customer);
    return { status: found?.status ?? null };
  },
  judge(data, args) {
    if (data.status === null) return fail(`customer ${args.customer} not found at ${args.bank}`);
    return verdict(data.status === args.equals, `customer status ${data.status}, wanted ${args.equals}`);
  },
};

type Line = { amount_minor: number; narration: string; session_id?: string };

export const statement_has: Check = {
  async collect(ctx, args) {
    const { bank, rows } = await accountsFor(ctx, args);
    const lines: Line[] = [];
    for (const r of rows) {
      const got = await ctx.beerus.listAll<Line>(["statement", r.nuban, "--bank", bank]);
      lines.push(...got.map((l) => ({ amount_minor: l.amount_minor, narration: l.narration, session_id: l.session_id })));
    }
    return { accounts: rows.length, lines };
  },
  judge(data, args) {
    if (data.accounts === 0) return fail(`no account found for ${describeSelector(args)}`);
    const want = nairaToMinor(args.naira);
    const hits = (data.lines as Line[]).filter((l) => BigInt(l.amount_minor) === want && (args.narration === undefined || l.narration.includes(args.narration)));
    return verdict(hits.length === args.count, `${hits.length} statement lines of ${minorToNaira(want)}, wanted ${args.count}`);
  },
};

const nipSuccessCode = "00";

type Status = { to_nuban: string; amount_minor: number; status: string };

export const transfer_count: Check = {
  async collect(ctx, args) {
    const lines = await ctx.beerus.listAll<Line>(["statement", args.from, "--bank", args.from_bank]);
    const sessions = [...new Set(lines.filter((l) => l.session_id && l.amount_minor < 0 && l.narration.startsWith("NIP TRF")).map((l) => l.session_id as string))];
    const to: string[] = [];
    for (const s of sessions) {
      const status = await ctx.beerus.json<Status>(["nip", "status", s]);
      if (status.status === nipSuccessCode) to.push(status.to_nuban);
    }
    return { to };
  },
  judge(data, args) {
    const n = (data.to as string[]).filter((t) => t === args.to).length;
    return verdict(n === args.count, `${n} transfers to ${args.to}, wanted ${args.count}`);
  },
};

