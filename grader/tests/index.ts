import type { Test } from "../../harness/schema.js";
import { substituteDeep, type Refs } from "../../harness/refs.js";
import type { CollectCtx } from "../checks/types.js";
import type { TestResult } from "./common.js";
import { payoutIdempotent, pendingStatus } from "./scripts.js";
import { creditOnce, webhookSignature } from "./webhooks.js";

export async function collectTests(tests: Test[], ctx: CollectCtx): Promise<TestResult[]> {
  const out: TestResult[] = [];
  for (const raw of tests) {
    const t = substituteDeep(raw, ctx.bindings.refs as Refs);
    try {
      if (t.kind === "webhook_signature") out.push(await webhookSignature(ctx, t));
      else if (t.kind === "credit_once") out.push(await creditOnce(ctx, t));
      else if (t.kind === "payout_idempotent") out.push(await payoutIdempotent(ctx, t));
      else out.push(await pendingStatus(ctx, t));
    } catch (err) {
      out.push({ kind: t.kind, passed: false, evidence: `test could not run: ${(err as Error).message}`, details: {} });
    }
  }
  return out;
}
