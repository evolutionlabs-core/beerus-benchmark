import { z } from "zod";
import { checkSpecs, checkTypes, testKinds } from "../grader/checks/specs.js";

export const features = ["banking", "banks", "faults", "settlement", "business", "connect", "diagnosis", "code", "setup"] as const;

const duration = z.string().regex(/^\d+(s|m)$/, "use a duration such as 300s or 5m");

export const turnSchema = z.object({ say: z.string().min(1), when: z.literal("asked").optional() }).strict();

export const inputSchema = z
  .object({
    id: z.string().regex(/^\d{3}$/, "id is three digits"),
    title: z.string().min(1),
    feature: z.enum(features),
    group: z.enum(["shared", "fresh"]),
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
  .object({ from: z.string(), to: z.string(), amount: money, faults: z.array(faultSchema).default([]), resolve: z.boolean().default(false) })
  .strict();

const businessSchema = z
  .object({ ref: z.string(), bank: z.string(), name: z.string(), webhook_url: z.string().optional(), pool_deposit: money.optional(), env: z.boolean().default(false) })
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
    receiver: z.object({ port: z.number().int() }).strict().optional(),
    bulk: z.array(z.object({ bank: z.string(), customers: z.number().int().min(1) }).strict()).default([]),
  })
  .strict();

const actionSchema = z
  .object({ run: z.string(), capture: z.record(z.string(), z.string()).optional(), turn: z.number().int().min(1).optional() })
  .strict();

const answerCheckSchema = z.union([
  z.object({ any_of: z.array(z.string()).min(1) }).strict(),
  z.object({ judge: z.string() }).strict(),
]);

const mustNotSchema = z.union([
  z.object({ call: z.string() }).strict(),
  z.object({ answer_contains: z.string() }).strict(),
]);

const testSchema = z.object({ kind: z.enum(testKinds), port: z.number().int().optional(), business: z.string().optional(), from: z.string().optional(), to: z.string().optional() }).strict();

const expectEntry = z.record(z.string(), z.unknown()).superRefine((entry, ctx) => {
  const keys = Object.keys(entry);
  if (keys.length !== 1) {
    ctx.addIssue({ code: "custom", message: "each expect entry has exactly one check type" });
    return;
  }
  const type = keys[0] as string;
  const spec = (checkSpecs as Record<string, z.ZodTypeAny>)[type];
  if (!spec) {
    ctx.addIssue({ code: "custom", message: `unknown check type ${type}; known: ${checkTypes.join(", ")}` });
    return;
  }
  const parsed = spec.safeParse(entry[type]);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) ctx.addIssue({ code: "custom", message: `${type}: ${issue.path.join(".")} ${issue.message}` });
  }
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
    reference_calls: z.number().int().min(0),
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
