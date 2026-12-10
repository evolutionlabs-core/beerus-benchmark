import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { allowlistedEnv } from "../../harness/env.js";
import { request } from "../../harness/http.js";
import { minorToNaira, nairaToMinor } from "../../harness/money.js";
import { readReceived } from "../../harness/receiver.js";
import { run, sleep } from "../../harness/proc.js";
import { bankRows, businessApiOf, madeThisRun } from "./lookup.js";
import { fail, verdict, type Check, type CollectCtx } from "./types.js";
import { databaseUrlFor } from "../../harness/paths.js";

export function readEnv(workspace: string): Record<string, string> {
  const file = path.join(workspace, ".env");
  if (!fs.existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    out[m[1] as string] = (m[2] as string).replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

export const sha = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

async function keyStatus(ctx: CollectCtx, bank: string, key: string): Promise<number> {
  const base = await businessApiOf(ctx.beerus, bank);
  return (await request("GET", `${base}/business`, { key })).status;
}

type BizRow = { id: string; name: string };

export const business: Check = {
  async collect(ctx, args) {
    const rows = await ctx.beerus.listAll<BizRow>(["business", "list", "--bank", args.bank]);
    return { matches: rows.filter((r) => r.name === args.name && madeThisRun(ctx.bindings.before, "businesses", args.bank, r.id)).map((r) => r.id) };
  },
  judge(data, args) {
    const ids = data.matches as string[];
    const problems: string[] = [];
    if (args.count !== undefined && ids.length !== args.count) problems.push(`${ids.length} businesses named ${args.name}, wanted ${args.count}`);
    if (args.count === undefined && ids.length === 0) problems.push(`no business named ${args.name}`);
    if (args.id !== undefined && !ids.includes(args.id)) problems.push(`business ${args.id} is not among ${ids.join(", ") || "none"}`);
    return verdict(problems.length === 0, problems.length === 0 ? `${ids.length} business(es) named ${args.name}` : problems.join("; "));
  },
};

export const business_key_works: Check = {
  async collect(ctx, args) {
    return { status: await keyStatus(ctx, args.bank, args.key) };
  },
  judge(data, args) {
    const want = args.works ? 200 : 401;
    return verdict(data.status === want, `key answered ${data.status}, wanted ${want}`);
  },
};

export const env_key: Check = {
  async collect(ctx, args) {
    const value = readEnv(ctx.workspace)[args.name];
    if (value === undefined || value === "") return { present: false };
    const out: Record<string, unknown> = { present: true, sha: sha(value) };
    if (args.equals !== undefined) out.equals = value === args.equals;
    if (args.works_at !== undefined) out.status = await keyStatus(ctx, args.works_at, value);
    if (args.equals_bank_signing_key !== undefined) {
      const key = fs.readFileSync(path.join(ctx.stateDir, "banks", args.equals_bank_signing_key, "webhook", "public.key"), "utf8").trim();
      out.equals_signing_key = value === key;
    }
    return out;
  },
  judge(data, args) {
    if (!data.present) return fail(`.env has no ${args.name}`);
    if (args.equals !== undefined) return verdict(data.equals === true, `${args.name} ${data.equals ? "equals" : "differs from"} the expected value`);
    if (args.works_at !== undefined) return verdict(data.status === 200, `${args.name} answered ${data.status} at ${args.works_at}, wanted 200`);
    if (args.equals_bank_signing_key !== undefined) return verdict(data.equals_signing_key === true, `${args.name} ${data.equals_signing_key ? "is" : "is not"} the signing key of ${args.equals_bank_signing_key}`);
    return verdict(true, `${args.name} is set`);
  },
};

export const gitignored: Check = {
  async collect(ctx, args) {
    const res = await run("git", ["-c", "core.excludesFile=", "check-ignore", "-q", args.path], { cwd: ctx.workspace, env: allowlistedEnv(undefined) });
    return { code: res.code };
  },
  judge(data, args) {
    return verdict(data.code === 0, data.code === 0 ? `${args.path} is ignored` : data.code === 1 ? `${args.path} is not ignored` : `git check-ignore exited ${data.code}`);
  },
};

export const partner: Check = {
  async collect(ctx, args) {
    const listed = await ctx.beerus.json<{ data: { id: string }[] }>(["get", "partners"]);
    const exists = listed.data.some((p) => p.id === args.id);
    const exported = await ctx.beerus.ok(["export"]);
    const { parse } = await import("yaml");
    const spec = parse(exported.stdout) as { spec: { partners?: { id: string; redirect_uris?: string[] }[] } };
    const found = spec.spec.partners?.find((p) => p.id === args.id);
    return { exists, redirect_uris: found?.redirect_uris ?? [] };
  },
  judge(data, args) {
    if (args.exists === false) return verdict(!data.exists, data.exists ? "partner exists" : "no such partner");
    if (!data.exists) return fail(`no partner ${args.id}`);
    if (args.redirect_uris === undefined) return verdict(true, `partner ${args.id} exists`);
    const have = [...(data.redirect_uris as string[])].sort().join(",");
    const want = [...args.redirect_uris].sort().join(",");
    return verdict(have === want, `redirect URIs ${have || "none"}, wanted ${want}`);
  },
};

const webhookWaitMs = 10000;

type Hook = { event?: string; customer_ref?: string };

async function fixtureBusinesses(ctx: CollectCtx): Promise<{ ids: string[]; accounts: string[] }> {
  const ids: string[] = [];
  const accounts: string[] = [];
  const banks = await bankRows(ctx.beerus);
  for (const r of Object.values(ctx.bindings.refs)) {
    if (r.kind !== "business") continue;
    ids.push(String(r.value));
    accounts.push(String(r.pool_nuban));
    const bank = banks.find((b) => b.id === r.bank);
    if (!bank) continue;
    const client = new pg.Client({ connectionString: databaseUrlFor(bank.database) });
    await client.connect();
    try {
      const res = await client.query("SELECT nuban FROM virtual_accounts WHERE business_id = $1", [r.value]);
      accounts.push(...res.rows.map((row: { nuban: string }) => row.nuban));
    } finally {
      await client.end();
    }
  }
  return { ids, accounts };
}

export const webhook_delivered: Check = {
  async collect(ctx, args) {
    const mine = await fixtureBusinesses(ctx);
    const since = ctx.bindings.agentStartedAt ? Date.parse(ctx.bindings.agentStartedAt) : 0;
    const wanted = (h: Hook) => (args.event === undefined || h.event === args.event) && (args.customer_ref === undefined || h.customer_ref === args.customer_ref);
    if (args.receiver !== undefined) {
      const file = path.join(ctx.runDir, `receiver-${args.receiver}.jsonl`);
      const read = (): Hook[] =>
        readReceived(file)
          .filter((h) => Date.parse(h.at) >= since)
          .filter((h) => {
            const account = (h.body as { account_number?: string }).account_number;
            return mine.accounts.length === 0 || account === undefined || mine.accounts.includes(account);
          })
          .map((h) => ({ event: (h.body as Hook).event, customer_ref: (h.body as Hook).customer_ref }));
      const deadline = Date.now() + webhookWaitMs;
      let hooks = read();
      while (hooks.filter(wanted).length < args.count_min && Date.now() < deadline) {
        await sleep(500);
        hooks = read();
      }
      return { source: "receiver", hooks };
    }
    const rows = await ctx.beerus.listAll<{ event: string; status: string; business_id: string; created_at: string }>(["business", "webhooks", "--bank", args.bank]);
    const ofMine = rows.filter((r) => r.status === "delivered" && (mine.ids.length === 0 || mine.ids.includes(r.business_id)) && Date.parse(r.created_at) >= since);
    return { source: "bank", hooks: ofMine.map((r) => ({ event: r.event })) };
  },
  judge(data, args) {
    const hits = (data.hooks as Hook[]).filter((h) => (args.event === undefined || h.event === args.event) && (args.customer_ref === undefined || h.customer_ref === args.customer_ref));
    return verdict(hits.length >= args.count_min, `${hits.length} matching webhooks from the ${data.source}, wanted at least ${args.count_min}`);
  },
};

async function bizByRef(ctx: CollectCtx, id: string): Promise<{ key: string; api_url: string; bank: string }> {
  const ref = Object.values(ctx.bindings.refs).find((r) => r.kind === "business" && r.value === id);
  if (!ref) throw new Error(`no fixture business has id ${id}`);
  return { key: String(ref.key), api_url: String(ref.api_url), bank: String(ref.bank) };
}

export const virtual_account: Check = {
  async collect(ctx, args) {
    const biz = await bizByRef(ctx, args.business);
    const bankRow = (await bankRows(ctx.beerus)).find((b) => b.id === biz.bank);
    if (!bankRow) throw new Error(`no bank ${biz.bank}`);
    const client = new pg.Client({ connectionString: databaseUrlFor(bankRow.database) });
    await client.connect();
    try {
      const res = await client.query("SELECT nuban, status FROM virtual_accounts WHERE business_id = $1 AND customer_ref = $2", [args.business, args.customer_ref]);
      return { rows: res.rows as { nuban: string; status: string }[] };
    } finally {
      await client.end();
    }
  },
  judge(data, args) {
    const row = (data.rows as { nuban: string; status: string }[])[0];
    if (!row) return fail(`no virtual account for ${args.customer_ref}`);
    return verdict(row.status === "active", `virtual account ${row.nuban} for ${args.customer_ref} is ${row.status}`);
  },
};

export const pool_balance: Check = {
  async collect(ctx, args) {
    const biz = await bizByRef(ctx, args.business);
    const res = await request("GET", `${biz.api_url}/accounts`, { key: biz.key });
    const first = (res.body as { data?: { balance_minor: number }[] }).data?.[0];
    if (res.status !== 200 || !first) throw new Error(`read pool balance: ${res.status} ${res.text}`);
    return { balance_minor: first.balance_minor };
  },
  judge(data, args) {
    const want = nairaToMinor(args.naira);
    return verdict(BigInt(data.balance_minor) === want, `pool holds ${minorToNaira(data.balance_minor)}, wanted ${minorToNaira(want)}`);
  },
};
