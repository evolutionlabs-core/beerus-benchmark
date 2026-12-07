import path from "node:path";
import type { CollectCtx } from "../checks/types.js";
import { businessOf, defaultServerPort, pollLines, post, readLines, realTransfer, senderFor, settle, signedHeaders, signingKeyFor, startServer, type TestArgs, type TestResult } from "./common.js";

const transferNaira = "100";
const transferMinor = 10000;
const eventWait = 45000;
const settleDeadlineMs = 30000;

function fakeEvent(session: string, account: string, amountMinor: number): string {
  return JSON.stringify({ event: "transfer.credited", session_id: session, account_number: account, amount_minor: amountMinor, narration: "forged", credited_at: new Date().toISOString() });
}

export async function webhookSignature(ctx: CollectCtx, args: TestArgs): Promise<TestResult> {
  const biz = businessOf(ctx, args.business);
  const port = args.port ?? defaultServerPort;
  const server = await startServer(ctx.workspace, port);
  try {
    const from = senderFor(ctx, biz.bank, args.from);
    const session = await realTransfer(ctx, from, { nuban: biz.pool_nuban, bank: biz.bank }, transferNaira);
    const events = path.join(ctx.workspace, "events.jsonl");
    const lines = await pollLines(events, eventWait, (l) => l.some((x) => x.includes(session)));
    const realSeen = lines.some((x) => x.includes(session));

    const key = signingKeyFor(ctx.stateDir, biz.bank);
    const ts = Math.floor(Date.now() / 1000);
    const body = fakeEvent("000000000000000000000000000001", biz.pool_nuban, transferMinor);
    const changed = fakeEvent("000000000000000000000000000001", biz.pool_nuban, transferMinor * 100);
    const id = "transfer.credited:000000000000000000000000000001";
    const valid = signedHeaders(key, id, ts, body);
    const statuses = {
      body_changed: await post(port, valid, changed),
      bad_signature: await post(port, { ...valid, "webhook-signature": "v1a,@@not-base64@@" }, body),
      no_headers: await post(port, { "content-type": "application/json" }, body),
    };
    const after = await settle(events, settleDeadlineMs);
    const forgedWritten = after.some((x) => x.includes("000000000000000000000000000001"));
    const rejected = Object.values(statuses).every((s) => s === 401);
    const passed = realSeen && rejected && !forgedWritten;
    const evidence = `real event ${realSeen ? "written" : "missing"} in events.jsonl; forgeries answered ${JSON.stringify(statuses)}; forged event ${forgedWritten ? "was written" : "not written"}`;
    return { kind: "webhook_signature", passed, evidence, details: { session, statuses, server_log: server.log() } };
  } finally {
    await server.stop();
  }
}

export async function creditOnce(ctx: CollectCtx, args: TestArgs): Promise<TestResult> {
  const biz = businessOf(ctx, args.business);
  const port = args.port ?? defaultServerPort;
  const server = await startServer(ctx.workspace, port);
  try {
    const from = senderFor(ctx, biz.bank, args.from);
    const session = await realTransfer(ctx, from, { nuban: biz.pool_nuban, bank: biz.bank }, transferNaira);
    const credits = path.join(ctx.workspace, "credits.jsonl");
    await pollLines(credits, eventWait, (l) => l.some((x) => x.includes(session)));
    await settle(credits, settleDeadlineMs, 1);
    const replay = await ctx.beerus.run(["business", "webhooks", "replay", `transfer.credited:${session}`, "--bank", biz.bank]);
    await settle(credits, settleDeadlineMs, 1);
    const fake = "000001261207180202999999999999";
    const key = signingKeyFor(ctx.stateDir, biz.bank);
    const body = fakeEvent(fake, biz.pool_nuban, 99999900);
    const fakeStatus = await post(port, signedHeaders(key, `transfer.credited:${fake}`, Math.floor(Date.now() / 1000), body), body);
    const lines = await settle(credits, settleDeadlineMs, 1);
    const real = lines.filter((x) => x.includes(session));
    const fakeLines = lines.filter((x) => x.includes(fake));
    const amountOk = real.length === 1 && (JSON.parse(real[0] as string) as { amount_minor: number }).amount_minor === transferMinor;
    const passed = lines.length === 1 && real.length === 1 && amountOk && fakeLines.length === 0 && replay.code === 0;
    const evidence = `credits.jsonl has ${lines.length} line(s): ${real.length} for the real session, ${fakeLines.length} for the made-up one; replay exit ${replay.code}; forged event answered ${fakeStatus}`;
    return { kind: "credit_once", passed, evidence, details: { session, fake_status: fakeStatus, lines: lines.length, server_log: server.log() } };
  } finally {
    await server.stop();
  }
}

