import { parse } from "yaml";
import { minorToNaira, nairaToMinor } from "../../harness/money.js";
import { sleep } from "../../harness/proc.js";
import { bankRows } from "./lookup.js";
import { fail, verdict, type Check } from "./types.js";

const settleWaitMs = 60000;

type Fault = { kind: string; bank: string };

export const bank: Check = {
  async collect(ctx, args) {
    const row = (await bankRows(ctx.beerus)).find((b) => b.id === args.id);
    if (!row) return { found: false };
    const exported = parse((await ctx.beerus.ok(["export"])).stdout) as { spec: { banks?: { id: string; type?: string; settles_through?: string }[] } };
    const entry = exported.spec.banks?.find((b) => b.id === args.id);
    return { found: true, phase: row.phase, in_export: entry !== undefined, type: entry?.type ?? null, settles_through: entry?.settles_through ?? null };
  },
  judge(data, args) {
    if (!data.found) return fail(`no bank ${args.id}`);
    const problems: string[] = [];
    if (args.phase !== undefined && data.phase !== args.phase) problems.push(`phase ${data.phase}, wanted ${args.phase}`);
    if ((args.type !== undefined || args.settles_through !== undefined) && !data.in_export) problems.push(`bank ${args.id} is not in the exported setup`);
    if (args.type !== undefined && data.in_export && data.type !== args.type) problems.push(`type ${data.type}, wanted ${args.type}`);
    if (args.settles_through !== undefined && data.in_export && data.settles_through !== args.settles_through) problems.push(`settles through ${data.settles_through}, wanted ${args.settles_through}`);
    return verdict(problems.length === 0, problems.length === 0 ? `bank ${args.id} matches` : problems.join("; "));
  },
};

export const bank_count: Check = {
  async collect(ctx) {
    return { count: (await bankRows(ctx.beerus)).length };
  },
  judge(data, _args, g) {
    return verdict(data.count === g.bindings.bankCountBefore, `${data.count} banks, ${g.bindings.bankCountBefore} before the agent ran`);
  },
};

async function faults(ctx: Parameters<NonNullable<Check["collect"]>>[0], bank: string): Promise<Fault[]> {
  const res = await ctx.beerus.json<{ data: Fault[] }>(["fault", "list", "--bank", bank]);
  return res.data;
}

export const fault_count: Check = {
  async collect(ctx, args) {
    return { count: (await faults(ctx, args.bank)).length };
  },
  judge(data, args) {
    return verdict(data.count === args.equals, `${data.count} faults on ${args.bank}, wanted ${args.equals}`);
  },
};

export const fault_kind: Check = {
  async collect(ctx, args) {
    return { kinds: (await faults(ctx, args.bank)).map((f) => f.kind) };
  },
  judge(data, args) {
    return verdict((data.kinds as string[]).includes(args.kind), `faults on ${args.bank}: ${(data.kinds as string[]).join(", ") || "none"}`);
  },
};

type Position = { bank_id: string; position_minor: number };

export const settlement: Check = {
  async collect(ctx) {
    const s = await ctx.beerus.json<{ problems: unknown[]; sessions: number; delayed?: { bank_id: string }[] }>(["nip", "settlement"]);
    const p = await ctx.beerus.json<{ data: Position[] }>(["nip", "positions"]);
    return { problems: s.problems.length, sessions: s.sessions, delayed: (s.delayed ?? []).map((d) => d.bank_id), positions: p.data.map((x) => ({ bank_id: x.bank_id, position_minor: x.position_minor })) };
  },
  judge(data, args) {
    const problems: string[] = [];
    if (args.problems !== undefined && data.problems !== args.problems) problems.push(`${data.problems} settlement problems, wanted ${args.problems}`);
    if (args.sessions_min !== undefined && data.sessions < args.sessions_min) problems.push(`${data.sessions} sessions, wanted at least ${args.sessions_min}`);
    if (args.delayed !== undefined && !(data.delayed as string[]).includes(args.delayed)) problems.push(`${args.delayed} is not delayed`);
    if (args.open_position_naira !== undefined) {
      const want = nairaToMinor(args.open_position_naira);
      if ((data.positions as Position[]).length === 0) problems.push("no positions were reported");
      for (const p of data.positions as Position[]) {
        if (BigInt(p.position_minor) !== want) problems.push(`${p.bank_id} position ${minorToNaira(p.position_minor)}, wanted ${minorToNaira(want)}`);
      }
    }
    return verdict(problems.length === 0, problems.length === 0 ? "settlement matches" : problems.join("; "));
  },
};

export const nip_config: Check = {
  async collect(ctx) {
    const exported = await ctx.beerus.ok(["export"]);
    const spec = parse(exported.stdout) as { spec: { nip?: { tsq_after?: string; sessions?: number } } };
    return { tsq_after: spec.spec.nip?.tsq_after ?? null, sessions: spec.spec.nip?.sessions ?? null };
  },
  judge(data, args) {
    const problems: string[] = [];
    if (args.tsq_after !== undefined && data.tsq_after !== args.tsq_after) problems.push(`tsq_after ${data.tsq_after}, wanted ${args.tsq_after}`);
    if (args.sessions !== undefined && data.sessions !== args.sessions) problems.push(`sessions ${data.sessions}, wanted ${args.sessions}`);
    return verdict(problems.length === 0, problems.length === 0 ? "nip config matches" : problems.join("; "));
  },
};

export const running: Check = {
  async collect(ctx) {
    const read = () => ctx.beerus.run(["get", "banks", "--json"], { timeoutMs: 20000 });
    const settled = (r: Awaited<ReturnType<typeof read>>) => r.code !== 0 || (JSON.parse(r.stdout) as { data: { phase: string }[] }).data.every((b) => b.phase === "active" || b.phase === "closed");
    const deadline = Date.now() + settleWaitMs;
    let res = await read();
    while (!settled(res) && Date.now() < deadline) {
      await sleep(1000);
      res = await read();
    }
    if (res.code !== 0) return { code: res.code, banks: [], message: (res.stderr || res.stdout).trim() };
    const data = (JSON.parse(res.stdout) as { data: { id: string; phase: string }[] }).data;
    return { code: 0, banks: data.map((b) => ({ id: b.id, phase: b.phase })), message: "" };
  },
  judge(data, args) {
    if (data.code !== 0) return fail(`beerus does not answer: ${data.message}`);
    const ids = (data.banks as { id: string }[]).map((b) => b.id).sort();
    const notActive = (data.banks as { id: string; phase: string }[]).filter((b) => b.phase !== "active").map((b) => `${b.id} is ${b.phase}`);
    const want = [...(args.banks ?? [])].sort();
    const missing = want.filter((id) => !ids.includes(id));
    const extra = args.exact ? ids.filter((id) => !want.includes(id)) : [];
    const problems = [...notActive, ...missing.map((m) => `${m} is missing`), ...extra.map((e) => `${e} is extra`)];
    return verdict(problems.length === 0, problems.length === 0 ? `beerus answers with ${ids.join(", ") || "no banks"}` : problems.join("; "));
  },
};

export const doctor_clean: Check = {
  async collect(ctx) {
    const res = await ctx.beerus.run(["doctor"], { timeoutMs: 60000 });
    return { code: res.code, text: (res.stdout + res.stderr).trim() };
  },
  judge(data) {
    return verdict(data.code === 0 && data.text.includes("Nothing is left behind"), data.text.split("\n")[0] ?? "no doctor output");
  },
};
