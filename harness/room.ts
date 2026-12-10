import type pg from "pg";
import type { CallRow } from "../grader/checks/types.js";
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

export function roomCallReason(calls: CallRow[]): string | null {
  const hit = calls.find((c) => roomMessage.test(c.stderr) || roomMessage.test(c.stdout));
  return hit === undefined ? null : `Postgres ran out of connections during call ${hit.seq} (beerus ${hit.argv.join(" ")}), so the run says nothing about the agent`;
}

export type Usage = { used: number; max: number };

export type Probe = () => Promise<Usage>;

export type Lease = { release: () => void };

export class RoomError extends Error {}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

export async function pgUsage(db: pg.Client): Promise<Usage> {
  const res = await db.query<Usage>("SELECT (SELECT count(*)::int FROM pg_stat_activity) AS used, (SELECT setting::int FROM pg_settings WHERE name = 'max_connections') AS max");
  const row = res.rows[0];
  if (!row) throw new Error("read Postgres connections: no row");
  return row;
}

export function stackFootprint(banks: number): number {
  return coreConnections + connectionsPerBank * banks + jobMargin;
}

export function footprint(c: Case, baseBanks: number): number {
  const stackBanks = c.fixture.stack === "none" ? 0 : baseBanks;
  const goldBanks = c.gold.actions.filter((a) => a.run !== undefined && /\bbank create\b/.test(a.run)).length;
  return stackFootprint(stackBanks + c.fixture.banks.length + goldBanks);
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
    const turn = this.gate;
    let next!: () => void;
    this.gate = new Promise<void>((resolve) => (next = resolve));
    await turn;
    try {
      return await this.claim(need, what, limitMs);
    } finally {
      next();
    }
  }

  private async claim(need: number, what: string, limitMs: number): Promise<Lease> {
    const deadline = this.now() + limitMs;
    for (;;) {
      const usage = await this.probe();
      if (this.external + need + beerusSpare > usage.max) throw new RoomError(`${what} needs up to ${plural(need, "connection")}, but Postgres allows ${usage.max} and ${this.external} were in use before the batch started`);
      if (usage.used + need + beerusSpare <= usage.max && this.external + this.held + need + beerusSpare <= usage.max) {
        this.held += need;
        let released = false;
        return {
          release: () => {
            if (released) return;
            released = true;
            this.held -= need;
          },
        };
      }
      if (this.now() >= deadline) throw new RoomError(`${what} found no room for ${plural(need, "connection")} in ${Math.round(limitMs / 1000)}s: Postgres has ${usage.used} of ${usage.max} in use and running cases hold ${this.held} more`);
      await this.wait(pollMs);
    }
  }
}
