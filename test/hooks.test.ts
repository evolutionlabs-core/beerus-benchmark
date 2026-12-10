import { describe, expect, it } from "vitest";
import { missedState, type HookRow } from "../harness/hooks.js";

const now = Date.parse("2026-12-10T10:00:00+01:00");
const at = (seconds: number) => new Date(now + seconds * 1000).toISOString();
const row = (over: Partial<HookRow>): HookRow => ({ business_id: "biz_1", status: "pending", attempts: 1, last_error: "connection refused", next_at: at(5), ...over });
const quietMs = 300000;

describe("missed webhooks", () => {
  it.each([
    { name: "nothing queued yet", rows: [], want: { ready: false } },
    { name: "queued, not tried yet", rows: [row({ attempts: 0, last_error: "", next_at: at(0) })], want: { ready: false } },
    { name: "failed once, retry in 5 seconds", rows: [row({})], want: { ready: false } },
    { name: "retry in 2 minutes", rows: [row({ attempts: 3, next_at: at(120) })], want: { ready: false } },
    { name: "retry in just under the quiet time", rows: [row({ attempts: 4, next_at: at(299) })], want: { ready: false } },
    { name: "retry in 10 minutes", rows: [row({ attempts: 4, next_at: at(600) })], want: { ready: true } },
    { name: "retry at the quiet time", rows: [row({ attempts: 4, next_at: at(300) })], want: { ready: true } },
    { name: "a retry time that cannot be read", rows: [row({ attempts: 4, next_at: "soon" })], want: { ready: false } },
    { name: "gave up", rows: [row({ status: "failed", attempts: 12, next_at: at(-5) })], want: { ready: true } },
    { name: "another business is ignored", rows: [row({ attempts: 4, next_at: at(600) }), row({ business_id: "biz_2", status: "delivered", attempts: 1, last_error: "" })], want: { ready: true } },
    { name: "one webhook still retrying soon", rows: [row({ attempts: 4, next_at: at(600) }), row({ next_at: at(30) })], want: { ready: false } },
    { name: "delivered before the receiver started", rows: [row({ status: "delivered", last_error: "" })], want: { ready: false, problem: "a webhook for biz_1 was delivered before its receiver started" } },
  ])("$name", ({ rows, want }) => {
    expect(missedState(rows, ["biz_1"], quietMs, now)).toEqual(want);
  });
});
