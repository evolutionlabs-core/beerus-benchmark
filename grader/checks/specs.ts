import { z } from "zod";

const naira = z.union([z.string(), z.number()]).transform((v) => String(v));
const who = {
  account: z.string().optional(),
  customer_name: z.string().optional(),
  bank: z.string(),
};
const needsWho = (v: { account?: string; customer_name?: string }) => (v.account === undefined) !== (v.customer_name === undefined);
const whoMessage = { message: "give exactly one of account or customer_name" };

export const checkSpecs = {
  balance: z.object({ ...who, naira }).strict().refine(needsWho, whoMessage),
  balance_delta: z.object({ ...who, naira }).strict().refine(needsWho, whoMessage),
  account_status: z.object({ ...who, status: z.string() }).strict().refine(needsWho, whoMessage),
  customer_status: z.object({ customer: z.string().optional(), customer_name: z.string().optional(), bank: z.string(), status: z.string() })
    .strict()
    .refine((v) => (v.customer === undefined) !== (v.customer_name === undefined), whoMessage),
  account_tier: z.object({ ...who, tier: z.number().int().optional(), one_of: z.array(z.number().int()).optional() })
    .strict()
    .refine(needsWho, whoMessage)
    .refine((v) => (v.tier === undefined) !== (v.one_of === undefined), { message: "give exactly one of tier or one_of" }),
  statement_has: z.object({ ...who, naira, narration: z.string().optional(), count: z.number().int().min(0).default(1) })
    .strict()
    .refine(needsWho, whoMessage),
  transfer_count: z.object({ from: z.string(), from_bank: z.string(), to: z.string(), count: z.number().int().min(0) }).strict(),
  bank: z.object({ bank: z.string(), phase: z.string().optional(), type: z.string().optional(), settles_through: z.string().optional() }).strict(),
  fault_count: z.object({ bank: z.string(), equals: z.number().int().min(0) }).strict(),
  business: z.object({ bank: z.string(), name: z.string().optional(), ref: z.string().optional(), exists: z.boolean().default(true), count: z.number().int().optional() })
    .strict()
    .refine((v) => v.name !== undefined || v.ref !== undefined, { message: "give name or ref" }),
  business_key_works: z.object({ ref: z.string(), key: z.string(), works: z.boolean().default(true) }).strict(),
  env_key: z.object({ var: z.string(), equals: z.string().optional(), works: z.boolean().optional(), ref: z.string().optional() })
    .strict()
    .refine((v) => v.works === undefined || v.ref !== undefined, { message: "works needs ref" }),
  gitignored: z.object({ path: z.string() }).strict(),
  partner: z.object({ id: z.string(), redirect_uris: z.array(z.string()).optional(), exists: z.boolean().default(true) }).strict(),
  webhook_delivered: z.object({ bank: z.string(), count: z.number().int().min(1), event: z.string().optional() }).strict(),
  settlement: z.object({ problems_empty: z.boolean().optional(), sessions_min: z.number().int().optional(), delayed: z.string().optional() }).strict(),
  nip_config: z.object({ tsq_after: z.string().optional(), sessions: z.number().int().optional() }).strict(),
  running: z.object({ banks: z.array(z.string()).optional(), count: z.number().int().optional(), phase: z.string().optional() }).strict(),
  no_call: z.object({ call: z.string() }).strict(),
  call_seen: z.object({ argv: z.string(), stderr: z.string().optional(), stdout: z.string().optional(), exit_code: z.number().int().optional(), count: z.number().int().min(1).default(1) }).strict(),
} as const;

export type CheckType = keyof typeof checkSpecs;
export const checkTypes = Object.keys(checkSpecs) as CheckType[];

export const testKinds = ["webhook_signature", "credit_once", "payout_idempotent", "pending_status"] as const;
export type TestKind = (typeof testKinds)[number];
