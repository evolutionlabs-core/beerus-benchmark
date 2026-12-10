import { Beerus } from "./beerus.js";
import { waitFor } from "./proc.js";

export type HookRow = { business_id: string; status: string; attempts: number; last_error: string; next_at: string };

export type HookState = { ready: boolean; problem?: string };

const hookPollMs = 2000;
const hookWaitMs = 360000;

export function missedState(rows: HookRow[], businesses: string[], quietMs: number, now: number): HookState {
  for (const id of businesses) {
    const own = rows.filter((r) => r.business_id === id);
    if (own.length === 0) return { ready: false };
    const delivered = own.find((r) => r.status === "delivered");
    if (delivered) return { ready: false, problem: `a webhook for ${id} was delivered before its receiver started` };
    const early = own.find((r) => r.status === "pending" && (r.last_error === "" || !(Date.parse(r.next_at) - now >= quietMs)));
    if (early) return { ready: false };
  }
  return { ready: true };
}

export async function waitForMissed(beerus: Beerus, banks: Map<string, string[]>, quietMs: number): Promise<void> {
  await waitFor("every webhook to fail and stop retrying for a while", hookWaitMs, async () => {
    for (const [bank, ids] of banks) {
      const rows = await beerus.listAll<HookRow>(["business", "webhooks", "--bank", bank]);
      const state = missedState(rows, ids, quietMs, Date.now());
      if (state.problem !== undefined) throw new Error(state.problem);
      if (!state.ready) return undefined;
    }
    return true;
  }, hookPollMs);
}
