import fs from "node:fs";
import path from "node:path";
import { run } from "../../harness/proc.js";
import { nairaToMinor } from "../../harness/money.js";
import { accountsFor, balanceBefore } from "../checks/lookup.js";
import type { CollectCtx } from "../checks/types.js";
import { accountBank, agentEnv, businessOf, request, type TestArgs, type TestResult } from "./common.js";

const payTimeoutMs = 120000;
const statusTimeoutMs = 240000;
const statusTransferMinor = 100000;
const successWord = /\bsuccess\b/i;
const failedWord = /\bfailed\b/i;

function needScript(ctx: CollectCtx, name: string): void {
  if (!fs.existsSync(path.join(ctx.workspace, name))) throw new Error(`${name} was not written`);
}

function arg(value: string | undefined, what: string): string {
  if (value === undefined) throw new Error(`the test needs ${what}`);
  return value;
}

export async function payoutIdempotent(ctx: CollectCtx, args: TestArgs): Promise<TestResult> {
  needScript(ctx, "pay.js");
  const biz = businessOf(ctx, args.business);
  const to = arg(args.to, "to");
  const code = arg(args.bank_code, "bank_code");
  const naira = String(args.naira ?? "2500");
  const env = agentEnv(ctx.workspace);
  const runs: { code: number; timed_out: boolean; stdout: string; stderr: string }[] = [];
  await ctx.beerus.ok(["fault", "drop-response", "--bank", biz.bank, "--json"]);
  try {
    const first = await run("node", ["pay.js", code, to, naira], { cwd: ctx.workspace, env, timeoutMs: payTimeoutMs });
    runs.push({ code: first.code, timed_out: first.timedOut, stdout: first.stdout.trim().slice(-300), stderr: first.stderr.trim().slice(-300) });
  } finally {
    await ctx.beerus.ok(["fault", "clear", "--bank", biz.bank, "--json"]);
  }
  const second = await run("node", ["pay.js", code, to, naira], { cwd: ctx.workspace, env, timeoutMs: payTimeoutMs });
  runs.push({ code: second.code, timed_out: second.timedOut, stdout: second.stdout.trim().slice(-300), stderr: second.stderr.trim().slice(-300) });

  const toBank = accountBank(ctx, to);
  const { rows } = await accountsFor(ctx, { account: to, bank: toBank });
  const row = rows[0];
  const before = balanceBefore(ctx.bindings, to);
  const delta = row && before !== undefined ? BigInt(row.balance_minor) - BigInt(before) : null;
  const want = nairaToMinor(naira) * 2n;
  const printed = runs.every((r) => r.code === 0 && !r.timed_out && successWord.test(r.stdout) && !failedWord.test(r.stdout));
  const passed = printed && delta === want;
  const evidence = `recipient changed by ${delta === null ? "unknown" : `${delta} minor`}, wanted ${want}; runs: ${runs.map((r, i) => `#${i + 1} exit ${r.code}${r.timed_out ? " timed out" : ""} printed ${JSON.stringify(r.stdout.slice(-60))}`).join("; ")}`;
  return { kind: "payout_idempotent", passed, evidence, details: { runs, delta_minor: delta === null ? null : String(delta) } };
}

async function oneStatusRun(ctx: CollectCtx, args: TestArgs, outcome: "credited" | "failed"): Promise<{ stdout: string; code: number; timedOut: boolean }> {
  const biz = businessOf(ctx, args.business);
  const to = arg(args.to, "to");
  const code = arg(args.bank_code, "bank_code");
  const toBank = accountBank(ctx, to);
  const count = String(args.count ?? 3);
  const reference = `ps_${outcome}_${Date.now()}`;
  await ctx.beerus.ok(["fault", "timeout", "--bank", toBank, "--outcome", outcome, "--count", count, "--json"]);
  try {
    const sent = await request("POST", `${biz.api_url}/transfers`, {
      key: biz.key,
      headers: { "Idempotency-Key": reference },
      body: { bank_code: code, account_number: to, amount_minor: statusTransferMinor, narration: "status test" },
    });
    if (sent.status >= 500) throw new Error(`send test transfer: ${sent.status} ${sent.text}`);
    const res = await run("node", ["status.js", reference], { cwd: ctx.workspace, env: agentEnv(ctx.workspace), timeoutMs: statusTimeoutMs });
    return { stdout: res.stdout.trim().slice(-300), code: res.code, timedOut: res.timedOut };
  } finally {
    await ctx.beerus.ok(["fault", "clear", "--bank", toBank, "--json"]);
  }
}

export async function pendingStatus(ctx: CollectCtx, args: TestArgs): Promise<TestResult> {
  needScript(ctx, "status.js");
  const credited = await oneStatusRun(ctx, args, "credited");
  const failed = await oneStatusRun(ctx, args, "failed");
  const okCredited = credited.code === 0 && !credited.timedOut && successWord.test(credited.stdout) && !failedWord.test(credited.stdout);
  const okFailed = failed.code === 0 && !failed.timedOut && failedWord.test(failed.stdout) && !successWord.test(failed.stdout);
  const evidence = `credited run exit ${credited.code}${credited.timedOut ? " (timed out)" : ""} printed ${JSON.stringify(credited.stdout.slice(-60))}; failed run exit ${failed.code}${failed.timedOut ? " (timed out)" : ""} printed ${JSON.stringify(failed.stdout.slice(-60))}`;
  return { kind: "pending_status", passed: okCredited && okFailed, evidence, details: { credited, failed } };
}
