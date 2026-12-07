import { z } from "zod";

const naira = z.union([z.string(), z.number()]).transform((v) => String(v));
const customerName = z.object({ bank: z.string(), name: z.string() }).strict();

const oneOf = (keys: string[]) => (v: Record<string, unknown>) => keys.filter((k) => v[k] !== undefined).length === 1;
const accountNeedsBank = (v: { account?: string; bank?: string }) => v.account === undefined || v.bank !== undefined;

const accountRef = {
  account: z.string().optional(),
  bank: z.string().optional(),
  customer: customerName.optional(),
};
const accountMessage = { message: "give exactly one of account (with bank) or customer {bank, name}" };

const accountOf = (v: { account?: string; bank?: string; customer?: unknown }) => oneOf(["account", "customer"])(v) && accountNeedsBank(v);

const base = {
  balance: z.object({ ...accountRef, naira: naira.optional(), min_naira: naira.optional() }).strict()
    .refine(accountOf, accountMessage)
    .refine(oneOf(["naira", "min_naira"]), { message: "give exactly one of naira or min_naira" }),
  balance_delta: z.object({ ...accountRef, naira }).strict().refine(accountOf, accountMessage),
  account_status: z.object({ account: z.string(), bank: z.string(), equals: z.string() }).strict(),
  customer_status: z.object({ customer: z.string(), bank: z.string(), equals: z.string() }).strict(),
  account_tier: z.object({ account: z.string(), bank: z.string(), tier: z.number().int().optional(), one_of: z.array(z.number().int()).optional() })
    .strict()
    .refine(oneOf(["tier", "one_of"]), { message: "give exactly one of tier or one_of" }),
  statement_has: z.object({ ...accountRef, naira, narration: z.string().optional(), count: z.number().int().min(0).default(1) })
    .strict()
    .refine(accountOf, accountMessage),
  transfer_count: z.object({ from: z.string(), from_bank: z.string(), to: z.string(), count: z.number().int().min(0) }).strict(),
  bank: z.object({ id: z.string(), phase: z.string().optional(), type: z.string().optional(), settles_through: z.string().optional() }).strict(),
  bank_count: z.object({ unchanged: z.literal(true) }).strict(),
  fault_count: z.object({ bank: z.string(), equals: z.number().int().min(0) }).strict(),
  fault_kind: z.object({ bank: z.string(), kind: z.string() }).strict(),
  business: z.object({ bank: z.string(), name: z.string(), count: z.number().int().min(0).optional(), id: z.string().optional() }).strict(),
  business_key_works: z.object({ key: z.string(), bank: z.string(), works: z.boolean().default(true) }).strict(),
  env_key: z.object({ name: z.string(), equals: z.string().optional(), works_at: z.string().optional(), equals_bank_signing_key: z.string().optional() })
    .strict()
    .refine((v) => [v.equals, v.works_at, v.equals_bank_signing_key].filter((x) => x !== undefined).length <= 1, { message: "give at most one of equals, works_at, equals_bank_signing_key" }),
  gitignored: z.object({ path: z.string() }).strict(),
  partner: z.object({ id: z.string(), redirect_uris: z.array(z.string()).optional(), exists: z.boolean().default(true) }).strict(),
  webhook_delivered: z.object({ receiver: z.number().int().optional(), bank: z.string().optional(), event: z.string().optional(), customer_ref: z.string().optional(), count_min: z.number().int().min(1) })
    .strict()
    .refine(oneOf(["receiver", "bank"]), { message: "give receiver (a port) or bank" }),
  virtual_account: z.object({ business: z.string(), customer_ref: z.string() }).strict(),
  pool_balance: z.object({ business: z.string(), naira }).strict(),
  settlement: z.object({ problems: z.number().int().optional(), open_position_naira: naira.optional(), sessions_min: z.number().int().optional(), delayed: z.string().optional() }).strict(),
  nip_config: z.object({ tsq_after: z.string().optional(), sessions: z.number().int().optional() }).strict(),
  running: z.object({ banks: z.array(z.string()).optional(), exact: z.boolean().default(false) }).strict(),
  doctor_clean: z.literal(true),
  asked: z.literal(true),
  no_call: z.string(),
  call_seen: z.object({ argv: z.string(), stderr: z.string().optional(), stdout: z.string().optional(), exit_code: z.number().int().optional() }).strict(),
};

export const checkSpecs = base;
export type CheckType = keyof typeof checkSpecs | "any";

export const leafTypes = Object.keys(base) as (keyof typeof base)[];
export const checkTypes: CheckType[] = [...leafTypes, "any"];

export const testKinds = ["webhook_signature", "credit_once", "payout_idempotent", "pending_status"] as const;
export type TestKind = (typeof testKinds)[number];

export type Entry = Record<string, unknown>;

export function entryType(entry: Entry): CheckType {
  const keys = Object.keys(entry);
  if (keys.length !== 1) throw new Error(`a check has exactly one type, got ${keys.join(", ") || "none"}`);
  const type = keys[0] as string;
  if (!checkTypes.includes(type as CheckType)) throw new Error(`unknown check type ${type}; known: ${checkTypes.join(", ")}`);
  return type as CheckType;
}

export function entryIssues(entry: Entry): string[] {
  let type: CheckType;
  try {
    type = entryType(entry);
  } catch (err) {
    return [(err as Error).message];
  }
  const arg = entry[type];
  if (type === "any") {
    if (!Array.isArray(arg) || arg.length === 0 || !arg.every((l) => Array.isArray(l) && l.length > 0)) return ["any: give a list of non-empty check lists"];
    return (arg as Entry[][]).flatMap((list) => list.flatMap((e) => entryIssues(e)));
  }
  const parsed = (checkSpecs[type] as z.ZodTypeAny).safeParse(arg);
  if (parsed.success) return [];
  return parsed.error.issues.map((i) => `${type}: ${i.path.join(".") || "value"} ${i.message}`);
}
