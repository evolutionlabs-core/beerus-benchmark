import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadCases } from "../harness/cases.js";
import { assertFits, capReason, footprint, onTopOfStack, Room, roomMessage, roomVerdict, RoomError, stackConnections, stackFootprint, waitLimitMs, workerCap, type Usage } from "../harness/room.js";

const cases = loadCases(path.join(import.meta.dirname, "..", "cases"));
const caseOf = (id: string) => cases.find((c) => c.id === id)!;

describe("what a case can need", () => {
  it.each([
    { id: "001", want: 40, why: "shared, two base banks" },
    { id: "009", want: 48, why: "shared, one bank in the fixture" },
    { id: "010", want: 48, why: "fresh, the gold creates a bank" },
    { id: "022", want: 40, why: "no stack, the gold creates two banks" },
    { id: "024", want: 48, why: "fresh, one bank in the fixture" },
  ])("case $id needs $want connections: $why", ({ id, want }) => {
    expect(footprint(caseOf(id), 2)).toBe(want);
  });

  it("matches a stack of two banks", () => {
    expect(stackFootprint(2)).toBe(40);
  });

  it("waits as long as the slowest case can take", () => {
    expect(waitLimitMs([caseOf("001")])).toBe((300 + 600) * 1000);
    expect(waitLimitMs([caseOf("001"), caseOf("025")])).toBe((2 * 600 + 600) * 1000);
  });
});

describe("workers that fit", () => {
  it.each([
    { name: "plenty of room", requested: 4, usage: { used: 9, max: 400 }, want: 4 },
    { name: "room for two", requested: 4, usage: { used: 9, max: 100 }, want: 2 },
    { name: "room for one", requested: 4, usage: { used: 60, max: 100 }, want: 1 },
    { name: "no room still runs one", requested: 4, usage: { used: 99, max: 100 }, want: 1 },
    { name: "asked for fewer", requested: 1, usage: { used: 9, max: 100 }, want: 1 },
  ])("$name", ({ requested, usage, want }) => {
    expect(workerCap(requested, usage, 40)).toBe(want);
  });

  it("says why", () => {
    expect(capReason(4, 2, { used: 9, max: 100 }, 40)).toBe("running 2 workers instead of 4: Postgres has 91 of 100 connections free and a worker can use up to 40");
    expect(capReason(4, 1, { used: 60, max: 100 }, 40)).toBe("running 1 worker instead of 4: Postgres has 40 of 100 connections free and a worker can use up to 40");
  });

  it("stops a batch whose case can never fit", () => {
    expect(() => assertFits([caseOf("024")], { used: 60, max: 100 }, 2)).toThrow("case 024 needs up to 48 connections and 5 spare, but Postgres has 60 of 100 in use; stop what else uses Postgres or raise max_connections");
    expect(() => assertFits([caseOf("024")], { used: 9, max: 100 }, 2)).not.toThrow();
  });
});

describe("Beerus's connection message", () => {
  it.each([
    { text: "beerus: Postgres has 93 of 100 connections in use; another bank needs up to 8 connections", want: true },
    { text: "Postgres has 1 of 1 connection in use", want: true },
    { text: "beerus: Bank B is repairing, so it cannot do this now.", want: false },
  ])("$text", ({ text, want }) => {
    expect(roomMessage.test(text)).toBe(want);
  });
});

describe("a run that Postgres starved", () => {
  const call = (seq: number, argv: string[], stderr: string) => ({ seq, turn: 1, at: "2026-12-10T10:00:00Z", argv, exit_code: 1, duration_ms: 5, stdout: "", stderr });
  const message = "beerus: Postgres has 93 of 100 connections in use; another bank needs up to 8 connections";
  const create = (seq: number, stderr = "") => call(seq, ["bank", "create", "--id", `bank-${seq}`], stderr);
  const reason = "Postgres ran out of connections during call 2 (beerus bank create --id bank-2)";

  it.each([
    { name: "no message", calls: [call(1, ["transfer"], "beerus: Bank B is not available right now")], gold: 1, passed: false, want: { reason: null, invalid: false } },
    { name: "failed after the message", calls: [call(1, ["get", "banks"], ""), create(2, message)], gold: 1, passed: false, want: { reason, invalid: true } },
    { name: "passed in spite of the message", calls: [create(1), create(2, message)], gold: 2, passed: true, want: { reason, invalid: false } },
    { name: "made more banks than the gold", calls: [create(1), create(2, message), create(3)], gold: 1, passed: false, want: { reason, invalid: false } },
    { name: "as many banks as the gold", calls: [create(1), create(2, message)], gold: 2, passed: false, want: { reason, invalid: true } },
    { name: "a rehearsal does not count", calls: [call(1, ["bank", "create", "--dry-run"], ""), create(2, message)], gold: 1, passed: false, want: { reason, invalid: true } },
  ])("$name", ({ calls, gold, passed, want }) => {
    expect(roomVerdict(calls, gold, passed)).toEqual(want);
  });
});

type Clock = { at: number; waits: number };

function roomWith(usages: Usage[], external: number, onWait: (clock: Clock) => void = () => undefined) {
  const clock: Clock = { at: 0, waits: 0 };
  let i = 0;
  const probe = async () => usages[Math.min(i++, usages.length - 1)]!;
  const wait = async (ms: number) => {
    clock.at += ms;
    clock.waits++;
    onWait(clock);
  };
  return { room: new Room(probe, external, wait, () => clock.at), clock };
}

const calm: Usage = { used: 9, max: 100 };

describe("claiming room", () => {
  it("claims at once when there is room", async () => {
    const { room, clock } = roomWith([calm], 9);
    await room.reserve(40, "case 001", 60000);
    expect(clock.waits).toBe(0);
  });

  it("holds a claim until it is released, so two workers cannot take the same room", async () => {
    const releases: (() => void)[] = [];
    const { room, clock } = roomWith([calm], 9, () => releases.shift()?.());
    const first = await room.reserve(60, "case 001", 60000);
    releases.push(first.release);
    const second = room.reserve(60, "case 002", 60000);
    const third = room.reserve(20, "case 003", 60000);
    await second;
    await third;
    expect(clock.waits).toBe(1);
  });

  it("serves claims in the order they asked", async () => {
    const order: string[] = [];
    const { room } = roomWith([calm], 9);
    const first = await room.reserve(60, "first", 60000);
    const big = room.reserve(60, "big", 60000).then((l) => {
      order.push("big");
      return l;
    });
    const small = room.reserve(10, "small", 60000).then((l) => {
      order.push("small");
      return l;
    });
    await Promise.resolve();
    first.release();
    await Promise.all([big, small]);
    expect(order).toEqual(["big", "small"]);
  });

  it("waits while other users of Postgres fill it", async () => {
    const { room, clock } = roomWith([{ used: 80, max: 100 }, { used: 70, max: 100 }, calm], 9);
    await room.reserve(40, "case 001", 60000);
    expect(clock.waits).toBe(2);
  });

  it("counts a release only once", async () => {
    const { room, clock } = roomWith([calm], 9);
    const first = await room.reserve(60, "a", 60000);
    first.release();
    first.release();
    await room.reserve(60, "b", 60000);
    await expect(room.reserve(40, "c", 3000)).rejects.toThrow(new RoomError("c found no room for 40 connections in 3s: Postgres has 9 of 100 in use and running cases hold 60 more"));
    expect(clock.at).toBe(3000);
  });

  it("counts the wait of a queued claim from when it asked", async () => {
    const { room, clock } = roomWith([calm], 9);
    await room.reserve(60, "first", 60000);
    const second = room.reserve(60, "second", 3000);
    const third = room.reserve(60, "third", 3000);
    const results = await Promise.allSettled([second, third]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(clock.at).toBe(3000);
    expect(clock.waits).toBe(3);
  });

  it("lets workers at the cap keep warm stacks and run job after job without waiting", async () => {
    const workers = workerCap(4, calm, stackFootprint(2));
    expect(workers).toBe(2);
    const { room, clock } = roomWith([{ used: 9 + 12 * workers, max: 100 }], 9);
    const c = caseOf("001");
    const stacks = [];
    for (let w = 0; w < workers; w++) {
      const lease = await room.reserve(footprint(c, 2), "case 001", 60000);
      stacks.push(lease.split(stackConnections(2)));
      lease.release();
    }
    for (let job = 0; job < 5; job++) {
      for (let w = 0; w < workers; w++) {
        const lease = await room.reserve(onTopOfStack(c, 2), "case 002", 60000);
        lease.release();
      }
    }
    expect(clock.waits).toBe(0);
    stacks.forEach((l) => l.release());
    await room.reserve(footprint(caseOf("024"), 2), "case 024", 60000);
    expect(clock.waits).toBe(0);
  });

  it("gives up at the deadline and says what held the room", async () => {
    const { room } = roomWith([{ used: 90, max: 100 }], 9);
    await expect(room.reserve(40, "case 024", 5000)).rejects.toThrow("case 024 found no room for 40 connections in 5s: Postgres has 90 of 100 in use and running cases hold 0 more");
  });

  it("fails at once when the case can never fit", async () => {
    const { room, clock } = roomWith([{ used: 60, max: 100 }], 60);
    await expect(room.reserve(48, "case 024", 60000)).rejects.toThrow("case 024 needs up to 48 connections, but Postgres allows 100 and 60 were in use before the batch started");
    expect(clock.waits).toBe(0);
  });
});
