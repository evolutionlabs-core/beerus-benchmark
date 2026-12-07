import { describe, expect, it } from "vitest";
import { fill, substitute, substituteDeep, type Refs } from "../harness/refs.js";
import { minorToNaira, nairaToMinor } from "../harness/money.js";

const refs: Refs = {
  ada: { kind: "customer", value: "cus_1", id: "cus_1", name: "Ada Obi 015" },
  "ada.acct": { kind: "account", value: "0000000014", bank: "bank-a" },
  biz: { kind: "business", value: "biz_9", key: "bk_test_x" },
};

describe("ref substitution", () => {
  it.each([
    { text: "send from @ada.acct now", want: "send from 0000000014 now" },
    { text: "@ada", want: "cus_1" },
    { text: "@ada.name", want: "Ada Obi 015" },
    { text: "@ada.acct.bank", want: "bank-a" },
    { text: "key @biz.key and id @biz", want: "key bk_test_x and id biz_9" },
    { text: "mail me@example.com", want: "mail me@example.com" },
  ])("$text", ({ text, want }) => {
    expect(substitute(text, refs)).toBe(want);
  });

  it("names the ref it cannot resolve", () => {
    expect(() => substitute("@nobody", refs)).toThrow("unknown ref @nobody");
    expect(() => substitute("@ada.phone", refs)).toThrow("@ada.phone: ada has no field phone");
    expect(() => substitute("@biz.key.x", refs)).toThrow("@biz.key.x: biz has no nested field key.x");
  });

  it("substitutes through nested values", () => {
    expect(substituteDeep({ a: ["@ada"], b: { c: "@biz.key" }, d: 1 }, refs)).toEqual({ a: ["cus_1"], b: { c: "bk_test_x" }, d: 1 });
  });

  it("fills captures and leaves unknown braces", () => {
    expect(fill("nip status {session} {30} {nope}", { session: "000001" })).toBe("nip status 000001 {30} {nope}");
  });
});

describe("money", () => {
  it.each([
    { naira: "39939.25", minor: 3993925n },
    { naira: "5000", minor: 500000n },
    { naira: 0, minor: 0n },
    { naira: "1,000.5", minor: 100050n },
    { naira: "-0.75", minor: -75n },
  ])("$naira", ({ naira, minor }) => {
    expect(nairaToMinor(naira)).toBe(minor);
    expect(nairaToMinor(minorToNaira(minor))).toBe(minor);
  });

  it("rejects floats with too many digits", () => {
    expect(() => nairaToMinor("1.234")).toThrow('bad naira amount "1.234"');
    expect(minorToNaira(-75n)).toBe("-0.75");
  });
});
