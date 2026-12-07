const tokenPatterns = [/\bbk_(?:test|live)_[A-Za-z0-9_-]+/g, /\bsk_[A-Za-z0-9_-]{8,}/g, /\bwhsk_[A-Za-z0-9+/=]+/g, /\bwhpk_[A-Za-z0-9+/=]+/g];
const secretName = /(KEY|SECRET|TOKEN|PASSWORD)/i;
const mark = "[redacted]";

export function secretEnvValues(env: Record<string, string>): string[] {
  return Object.entries(env)
    .filter(([name, value]) => value.length >= 8 && (secretName.test(name) || tokenPatterns.some((p) => new RegExp(p.source).test(value))))
    .map(([, value]) => value);
}

export function redactText(text: string, secrets: string[]): string {
  let out = text;
  for (const s of [...secrets].filter((x) => x.length >= 8).sort((a, b) => b.length - a.length)) out = out.split(s).join(mark);
  for (const p of tokenPatterns) out = out.replace(p, mark);
  return out;
}

export function redactDeep<T>(value: T, secrets: string[]): T {
  if (typeof value === "string") return redactText(value, secrets) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, secrets)) as T;
  if (value !== null && typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactDeep(v, secrets);
    return out as T;
  }
  return value;
}
