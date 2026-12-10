import type pg from "pg";
import { isRehearsal, type CallRow } from "../grader/checks/types.js";
import type { Case } from "./cases.js";
import { sleep } from "./proc.js";
import { seconds } from "./schema.js";

export const connectionsPerBank = 8;
export const coreConnections = 2 * connectionsPerBank;
export const beerusSpare = 5;
export const jobMargin = connectionsPerBank;
export const buildAllowanceSeconds = 600;

const pollMs = 1000;

export const roomMessage = /Postgres has \d+ of \d+ connections? in use/;

export function bankCreates(calls: CallRow[]): number {
  return calls.filter((c) => c.argv[0] === "bank" && c.argv[1] === "create" && !isRehearsal(c.argv)).length;
}

export type RoomVerdict = { reason: string | null; invalid: boolean };

export function roomVerdict(calls: CallRow[], goldBanks: number, passed: boolean): RoomVerdict {
  const hit = calls.find((c) => roomMessage.test(c.stderr) || roomMessage.test(c.stdout));
  if (hit === undefined) return { reason: null, invalid: false };
  const reason = `Postgres ran out of connections during call ${hit.seq} (beerus ${hit.argv.join(" ")})`;
  return { reason, invalid: !passed && bankCreates(calls) <= goldBanks };
}

export type Usage = { used: number; max: number };

export type Probe = () => Promise<Usage>;

export type Lease = { release: () => void; split: (part: number) => Lease };

export class RoomError extends Error {}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

export async function pgUsage(db: pg.Client): Promise<Usage> {
  const res = await db.query<Usage>("SELECT (SELECT count(*)::int FROM pg_stat_activity) AS used, (SELECT setting::int FROM pg_settings WHERE name = 'max_connections') AS max");
  const row = res.rows[0];
  if (!row) throw new Error("read Postgres connections: no row");
  return row;
}

export function stackConnections(banks: number): number {
  return coreConnections + connectionsPerBank * banks;
}

export function stackFootprint(banks: number): number {
  return stackConnections(banks) + jobMargin;
}

export function goldBankCount(c: Case): number {
  return c.gold.actions.filter((a) => a.run !== undefined && /\bbank create\b/.test(a.run)).length;
}

export function footprint(c: Case, baseBanks: number): number {
  const stackBanks = c.fixture.stack === "none" ? 0 : baseBanks;
  return stackFootprint(stackBanks + c.fixture.banks.length + goldBankCount(c));
}

export function onTopOfStack(c: Case, baseBanks: number): number {
  return footprint(c, baseBanks) - stackConnections(baseBanks);
}

export function assertFits(cases: Case[], usage: Usage, baseBanks: number): void {
  for (const c of cases) {
    const need = footprint(c, baseBanks);
    if (usage.used + need + beerusSpare > usage.max) throw new Error(`case ${c.id} needs up to ${plural(need, "connection")} and ${beerusSpare} spare, but Postgres has ${usage.used} of ${usage.max} in use; stop what else uses Postgres or raise max_connections`);
  }
}

export function workerCap(requested: number, usage: Usage, perWorker: number): number {
  const fit = Math.floor((usage.max - usage.used - beerusSpare) / perWorker);
  return Math.max(1, Math.min(requested, fit));
}

export function capReason(requested: number, cap: number, usage: Usage, perWorker: number): string {
  return `running ${plural(cap, "worker")} instead of ${requested}: Postgres has ${usage.max - usage.used} of ${usage.max} connections free and a worker can use up to ${perWorker}`;
}

export function waitLimitMs(cases: Case[]): number {
  return Math.max(...cases.map((c) => (c.input.turns.length * seconds(c.input.timeout) + buildAllowanceSeconds) * 1000));
}

export class Room {
  private held = 0;
  private gate: Promise<void> = Promise.resolve();

  constructor(
    private readonly probe: Probe,
    readonly external: number,
    private readonly wait: (ms: number) => Promise<void> = sleep,
    private readonly now: () => number = Date.now,
  ) {}

  static async open(probe: Probe): Promise<{ room: Room; usage: Usage }> {
    const usage = await probe();
    return { room: new Room(probe, usage.used), usage };
  }

  async reserve(need: number, what: string, limitMs: number): Promise<Lease> {
    const deadline = this.now() + limitMs;
    const turn = this.gate;
    let next!: () => void;
    this.gate = new Promise<void>((resolve) => (next = resolve));
    await turn;
    try {
      return await this.claim(need, what, limitMs, deadline);
    } finally {
      next();
    }
  }

  private lease(amount: number): Lease {
    let left = amount;
    return {
      release: () => {
        this.held -= left;
        left = 0;
      },
      split: (part) => {
        const taken = Math.min(part, left);
        left -= taken;
        return this.lease(taken);
      },
    };
  }

  private async claim(need: number, what: string, limitMs: number, deadline: number): Promise<Lease> {
    for (;;) {
      const usage = await this.probe();
      if (this.external + need + beerusSpare > usage.max) throw new RoomError(`${what} needs up to ${plural(need, "connection")}, but Postgres allows ${usage.max} and ${this.external} were in use before the batch started`);
      if (Math.max(usage.used, this.held) + need + beerusSpare <= usage.max && this.external + this.held + need + beerusSpare <= usage.max) {
        this.held += need;
        return this.lease(need);
      }
      if (this.now() >= deadline) throw new RoomError(`${what} found no room for ${plural(need, "connection")} in ${Math.round(limitMs / 1000)}s: Postgres has ${usage.used} of ${usage.max} in use and running cases hold ${this.held} more`);
      await this.wait(pollMs);
    }
  }
}
