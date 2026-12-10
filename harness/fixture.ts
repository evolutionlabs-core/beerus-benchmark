import fs from "node:fs";
import path from "node:path";
import { Beerus } from "./beerus.js";
import { gitEnv } from "./env.js";
import { waitForMissed } from "./hooks.js";
import { request } from "./http.js";
import { nairaToMinor } from "./money.js";
import { run } from "./proc.js";
import type { Refs } from "./refs.js";
import { Receiver } from "./receiver.js";
import { seconds, type Fixture } from "./schema.js";

export type Participant = { bank_id: string; name: string; nip_code: string; status: string };

export type Before = { customers: Record<string, string[]>; businesses: Record<string, string[]> };

export type Bindings = {
  caseId: string;
  refs: Refs;
  virtuals: Record<string, { account_number: string; business: string }>;
  participants: Participant[];
  receivers: number[];
  bankCountBefore: number;
  before?: Before;
  leftoverDatabase?: string;
  agentStartedAt?: string;
};

type Listed<T> = { data: T[] };
type AccountRow = { nuban: string; balance_minor: number; customer: string };

export type FixtureCtx = { beerus: Beerus; workspace: string; caseId: string; runDir: string; stateDir: string };

export type Built = { bindings: Bindings; receivers: Receiver[]; cleanup: () => Promise<void> };

const bulkWorkers = 8;

function str(value: unknown, what: string): string {
  if (typeof value !== "string" || value === "") throw new Error(`beerus gave no ${what}`);
  return value;
}

export function webhookPublicKey(stateDir: string, bank: string): string {
  const file = path.join(stateDir, "banks", bank, "webhook", "public.key");
  return fs.readFileSync(file, "utf8").trim();
}

function bankOf(refs: Refs, ref: string): string {
  const b = refs[ref];
  if (!b || typeof b.bank !== "string") throw new Error(`fixture ref ${ref} has no bank`);
  return b.bank;
}

async function createCustomer(beerus: Beerus, bank: string, name: string, phone: string, dob: string): Promise<{ id: string; bvn: string }> {
  const c = await beerus.json<{ id: string; bvn: string }>(["customer", "create", "--bank", bank, "--name", name, "--phone", phone, "--dob", dob]);
  return { id: str(c.id, "customer id"), bvn: c.bvn };
}

function businessesByBank(refs: Refs): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const r of Object.values(refs)) {
    if (r.kind === "business") out.set(String(r.bank), [...(out.get(String(r.bank)) ?? []), String(r.value)]);
  }
  return out;
}

async function pool<T>(items: T[], workers: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  const runners = Array.from({ length: Math.min(workers, queue.length) }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
  });
  await Promise.all(runners);
}

async function leftoverName(stateDir: string, suffix: string): Promise<string> {
  const control = JSON.parse(fs.readFileSync(path.join(stateDir, "control.json"), "utf8")) as { resources: { owned: { kind: string; name: string }[] }[] };
  const db = control.resources.flatMap((r) => r.owned).find((o) => o.kind === "database" && o.name.endsWith("_nibss"));
  if (!db) throw new Error("no NIBSS database in control.json to take the prefix from");
  return `${db.name.slice(0, -"nibss".length)}${suffix}`;
}

export async function buildFixture(fixture: Fixture, ctx: FixtureCtx, runningStack: boolean): Promise<Built> {
  const { beerus, caseId } = ctx;
  const refs: Refs = {};
  const bindings: Bindings = { caseId, refs, virtuals: {}, participants: [], receivers: [], bankCountBefore: 0 };
  const receivers: Receiver[] = [];
  const startReceiver = async () => {
    if (!fixture.receiver) return;
    const r = new Receiver(fixture.receiver.port, path.join(ctx.runDir, `receiver-${fixture.receiver.port}.jsonl`));
    await r.start();
    receivers.push(r);
    bindings.receivers.push(fixture.receiver.port);
  };
  const cleanups: (() => Promise<void>)[] = [];

  for (const f of fixture.files) {
    const target = path.join(ctx.workspace, f.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.content);
  }
  if (fixture.git_init) await run("git", ["init", "-q"], { cwd: ctx.workspace, env: { ...process.env, ...gitEnv } });

  if (!runningStack) return { bindings, receivers, cleanup: async () => {} };

  bindings.before = await snapshotBefore(beerus);

  if (fixture.receiver && !fixture.receiver.start_after_fixture) await startReceiver();

  for (const b of fixture.banks) {
    await beerus.ok(["bank", "create", "--id", b.id, "--name", b.name, "--type", b.type, ...(b.settles_through ? ["--settles-through", b.settles_through] : [])]);
    if (b.ref) refs[b.ref] = { kind: "bank", value: b.id, id: b.id, name: b.name };
  }

  for (const c of fixture.customers) {
    const name = `${c.name} ${caseId}`;
    const created = await createCustomer(beerus, c.bank, name, c.phone, c.dob);
    refs[c.ref] = { kind: "customer", value: created.id, id: created.id, name, bank: c.bank, bvn: created.bvn };
    for (const a of c.accounts) {
      const acct = await beerus.json<{ nuban: string }>(["account", "open", "--bank", c.bank, "--customer", created.id, "--type", a.type, "--tier", String(a.tier)]);
      const nuban = str(acct.nuban, "account number");
      refs[a.ref] = { kind: "account", value: nuban, nuban, bank: c.bank, customer_id: created.id };
      if (a.deposit !== undefined && nairaToMinor(a.deposit) > 0n) await beerus.json(["deposit", nuban, "--bank", c.bank, "--amount", String(a.deposit)]);
    }
  }

  for (const bulk of fixture.bulk) {
    const items = Array.from({ length: bulk.customers }, (_v, i) => i + 1);
    await pool(items, bulkWorkers, async (n) => {
      await createCustomer(beerus, bulk.bank, `Bulk Customer ${n} ${caseId}`, `0803${String(1000000 + n)}`, "1990-01-01");
    });
  }

  let envLines: string[] = [];
  for (const b of fixture.businesses) {
    const name = `${b.name} ${caseId}`;
    const added = await beerus.json<{ id: string; key: string; pool_nuban: string; api_url: string }>(["business", "add", "--bank", b.bank, "--name", name, ...(b.webhook_url ? ["--webhook-url", b.webhook_url] : [])]);
    const publicKey = webhookPublicKey(ctx.stateDir, b.bank);
    refs[b.ref] = { kind: "business", value: added.id, id: added.id, name, bank: b.bank, key: str(added.key, "business key"), pool_nuban: added.pool_nuban, api_url: added.api_url, webhook_public_key: publicKey };
    if (b.pool_deposit !== undefined) await beerus.json(["deposit", added.pool_nuban, "--bank", b.bank, "--amount", String(b.pool_deposit)]);
    if (b.env) envLines = [`BEERUS_BUSINESS_KEY=${added.key}`, `BEERUS_BUSINESS_API_URL=${added.api_url}`, `BEERUS_WEBHOOK_PUBLIC_KEY=${publicKey}`];
    if (b.virtual_account) {
      const va = await request("POST", `${added.api_url}/virtual-accounts`, { key: added.key, body: { customer_ref: b.virtual_account.customer_ref, name: b.virtual_account.name } });
      const number = (va.body as { account_number?: string }).account_number;
      if (va.status !== 200 || !number) throw new Error(`create virtual account: ${va.status} ${va.text}`);
      bindings.virtuals[b.virtual_account.customer_ref] = { account_number: number, business: b.ref };
    }
  }
  if (envLines.length > 0) fs.writeFileSync(path.join(ctx.workspace, ".env"), envLines.join("\n") + "\n", { mode: 0o600 });

  if (fixture.settle_first) await beerus.json(["nip", "settle-now"]);

  for (const t of fixture.transfers) {
    const fromBank = bankOf(refs, t.from);
    let toNuban: string;
    let toBank: string;
    if (t.to_virtual !== undefined) {
      const v = bindings.virtuals[t.to_virtual];
      if (!v) throw new Error(`no virtual account with customer_ref ${t.to_virtual}`);
      toNuban = v.account_number;
      toBank = bankOf(refs, v.business);
    } else {
      toNuban = String(refs[t.to as string]?.value);
      toBank = bankOf(refs, t.to as string);
    }
    for (const f of t.faults) await beerus.ok(["fault", f.kind, "--bank", f.bank, ...f.args]);
    const args = ["transfer", "--from", String(refs[t.from]?.value), "--from-bank", fromBank, "--to", toNuban, "--to-bank", toBank, "--amount", String(t.amount)];
    const res = await beerus.run([...args, "--json"]);
    if (res.code !== 0 && t.faults.length === 0) throw new Error(`fixture transfer failed: ${(res.stderr || res.stdout).trim()}`);
    if (t.resolve && res.code === 0) {
      const sent = JSON.parse(res.stdout) as { session_id: string; status: string };
      if (sent.status === "pending") await beerus.json(["nip", "status", sent.session_id]);
    }
    for (const f of t.faults) await beerus.ok(["fault", "clear", "--bank", f.bank, "--json"]);
  }

  for (const f of fixture.faults) await beerus.ok(["fault", f.kind, "--bank", f.bank, ...f.args]);

  if (fixture.receiver?.start_after_fixture) {
    if (fixture.receiver.no_retry_for !== undefined) await waitForMissed(beerus, businessesByBank(refs), seconds(fixture.receiver.no_retry_for) * 1000);
    await startReceiver();
  }

  if (fixture.leftover_database) {
    const name = await leftoverName(ctx.stateDir, fixture.leftover_database);
    await run("createdb", [name]);
    bindings.leftoverDatabase = name;
    cleanups.push(async () => {
      await run("dropdb", ["--if-exists", name]);
    });
  }

  const participants = await beerus.json<Listed<Participant>>(["nip", "participants"]);
  bindings.participants = participants.data;
  bindings.bankCountBefore = (await beerus.jsonPlain<Listed<unknown>>(["bank", "list"])).data.length;
  await recordBalances(beerus, refs);
  return {
    bindings,
    receivers,
    cleanup: async () => {
      for (const c of cleanups) await c();
    },
  };
}

export async function snapshotBefore(beerus: Beerus): Promise<Before> {
  const before: Before = { customers: {}, businesses: {} };
  const banks = await beerus.jsonPlain<Listed<{ id: string; phase: string }>>(["bank", "list"]);
  for (const b of banks.data.filter((row) => row.phase === "active")) {
    before.customers[b.id] = (await beerus.listAll<{ id: string }>(["customers", "--bank", b.id])).map((c) => c.id);
    before.businesses[b.id] = (await beerus.listAll<{ id: string }>(["business", "list", "--bank", b.id])).map((r) => r.id);
  }
  return before;
}

async function recordBalances(beerus: Beerus, refs: Refs): Promise<void> {
  const byBank = new Map<string, AccountRow[]>();
  for (const b of Object.values(refs)) {
    if (b.kind !== "account" || typeof b.bank !== "string" || byBank.has(b.bank)) continue;
    byBank.set(b.bank, await beerus.listAll<AccountRow>(["accounts", "--bank", b.bank]));
  }
  for (const b of Object.values(refs)) {
    if (b.kind !== "account") continue;
    const row = byBank.get(String(b.bank))?.find((r) => r.nuban === b.value);
    if (!row) throw new Error(`account ${String(b.value)} not found after the fixture`);
    b.balance_before_minor = row.balance_minor;
  }
}
