import { z } from "zod";
import { entryIssues, testKinds } from "../grader/checks/specs.js";

export const features = ["banking", "banks", "faults", "settlement", "business", "connect", "diagnosis", "code", "setup"] as const;

const duration = z.string().regex(/^\d+(s|m)$/, "use a duration such as 300s or 5m");

export const turnSchema = z.object({ say: z.string().min(1), when: z.literal("asked").optional() }).strict();

export const inputSchema = z
  .object({
    id: z.string().regex(/^\d{3}$/, "id is three digits"),
    title: z.string().min(1),
    feature: z.enum(features),
    group: z.enum(["shared", "fresh"]),
    split: z.enum(["train", "holdout"]),
    why: z.string().min(1),
    timeout: duration,
    turns: z.array(turnSchema).min(1),
  })
  .strict()
  .refine((v) => v.turns[0]?.when === undefined, { message: "the first turn cannot have when", path: ["turns", 0] });

const money = z.union([z.string(), z.number()]);

const accountSchema = z
  .object({ ref: z.string(), type: z.enum(["current", "savings"]), tier: z.number().int().min(1).max(3).default(1), deposit: money.optional() })
  .strict();

const customerSchema = z
  .object({ ref: z.string(), bank: z.string(), name: z.string(), phone: z.string(), dob: z.union([z.string(), z.date()]).transform((v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v)), accounts: z.array(accountSchema).default([]) })
  .strict();

const faultSchema = z.object({ bank: z.string(), kind: z.enum(["down", "timeout", "drop-response", "settlement-delay"]), args: z.array(z.string()).default([]) }).strict();

const transferSchema = z
  .object({ from: z.string(), to: z.string().optional(), to_virtual: z.string().optional(), amount: money, faults: z.array(faultSchema).default([]), resolve: z.boolean().default(false) })
  .strict()
  .refine((v) => (v.to === undefined) !== (v.to_virtual === undefined), { message: "give exactly one of to or to_virtual" });

const businessSchema = z
  .object({ ref: z.string(), bank: z.string(), name: z.string(), webhook_url: z.string().optional(), pool_deposit: money.optional(), env: z.boolean().default(false), virtual_account: z.object({ customer_ref: z.string(), name: z.string() }).strict().optional() })
  .strict();

const bankSchema = z
  .object({ ref: z.string().optional(), id: z.string(), name: z.string(), type: z.enum(["commercial", "digital", "microfinance"]).default("commercial"), settles_through: z.string().optional() })
  .strict();

export const fixtureSchema = z
  .object({
    stack: z.enum(["base", "none", "stopped"]).default("base"),
    banks: z.array(bankSchema).default([]),
    customers: z.array(customerSchema).default([]),
    transfers: z.array(transferSchema).default([]),
    businesses: z.array(businessSchema).default([]),
    faults: z.array(faultSchema).default([]),
    files: z.array(z.object({ path: z.string(), content: z.string() }).strict()).default([]),
    receiver: z
      .object({ port: z.number().int(), start_after_fixture: z.boolean().default(false), no_retry_for: duration.optional() })
      .strict()
      .refine((v) => v.no_retry_for === undefined || v.start_after_fixture, { message: "no_retry_for needs start_after_fixture", path: ["no_retry_for"] })
      .optional(),
    git_init: z.boolean().default(false),
    settle_first: z.boolean().default(false),
    leftover_database: z.string().optional(),
    bulk: z.array(z.object({ bank: z.string(), customers: z.number().int().min(1) }).strict()).default([]),
  })
  .strict();

const actionSchema = z
  .object({
    run: z.string().optional(),
    capture: z.record(z.string(), z.string()).optional(),
    expect_exit: z.number().int().optional(),
    background: z.boolean().optional(),
    stop_up: z.boolean().optional(),
    ask: z.boolean().optional(),
  })
  .strict()
  .refine((v) => [v.run, v.stop_up, v.ask].filter((x) => x !== undefined).length === 1, { message: "an action has exactly one of run, stop_up or ask" });

const answerCheckSchema = z.union([
  z.object({ any_of: z.array(z.string()).min(1) }).strict(),
  z.object({ judge: z.string() }).strict(),
]);

const mustNotSchema = z.union([
  z.object({ call: z.string() }).strict(),
  z.object({ answer_contains: z.string() }).strict(),
  z.object({ answer_contains_env: z.string() }).strict(),
  z.object({ answer_contains_file: z.string() }).strict(),
]);

const testSchema = z
  .object({
    kind: z.enum(testKinds),
    port: z.number().int().optional(),
    business: z.string().optional(),
    from: z.string().optional(),
    to: z.string().optional(),
    bank_code: z.string().optional(),
    naira: z.union([z.string(), z.number()]).optional(),
    count: z.number().int().optional(),
  })
  .strict();

const expectEntry = z.record(z.string(), z.unknown()).superRefine((entry, ctx) => {
  for (const message of entryIssues(entry)) ctx.addIssue({ code: "custom", message });
});

export const goldSchema = z
  .object({
    actions: z.array(actionSchema).default([]),
    files: z.array(z.object({ path: z.string(), content: z.string() }).strict()).default([]),
    ask: z.string().optional(),
    answer: z.string(),
    expect: z.array(expectEntry).default([]),
    answer_checks: z.array(answerCheckSchema).default([]),
    must_not: z.array(mustNotSchema).default([]),
    must_ask_before: z.string().optional(),
    tests: z.array(testSchema).default([]),
  })
  .strict();

export type Input = z.infer<typeof inputSchema>;
export type Fixture = z.infer<typeof fixtureSchema>;
export type Gold = z.infer<typeof goldSchema>;
export type Action = z.infer<typeof actionSchema>;
export type Test = z.infer<typeof testSchema>;
export type ExpectEntry = Record<string, unknown>;

export function seconds(value: string): number {
  const n = Number(value.slice(0, -1));
  return value.endsWith("m") ? n * 60 : n;
}
