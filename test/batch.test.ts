import { describe, expect, it } from "vitest";
import { rebuildReason } from "../harness/batch.js";

describe("when the shared stack is rebuilt before a case", () => {
  it.each([
    { name: "new case on a healthy stack", sick: undefined, seen: ["001"], id: "018", want: undefined },
    { name: "a case that already ran on it", sick: undefined, seen: ["001", "018"], id: "018", want: "case 018 already ran on it" },
    { name: "a sick stack", sick: "bank-b is suspended", seen: [], id: "018", want: "bank-b is suspended" },
    { name: "a sick stack that also ran the case", sick: "beerus stopped answering", seen: ["018"], id: "018", want: "beerus stopped answering" },
  ])("$name", ({ sick, seen, id, want }) => {
    expect(rebuildReason(sick, new Set(seen), id)).toBe(want);
  });
});
