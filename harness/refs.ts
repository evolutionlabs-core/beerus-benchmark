export type Binding = { kind: string; value?: string; [field: string]: unknown };
export type Refs = Record<string, Binding>;

const refPattern = /(?<![\w])@([A-Za-z][\w-]*(?:\.[\w-]+)*)/g;

export class RefError extends Error {}

export function lookup(refs: Refs, token: string): string {
  const parts = token.split(".");
  for (let n = parts.length; n >= 1; n--) {
    const name = parts.slice(0, n).join(".");
    const binding = refs[name];
    if (!binding) continue;
    const rest = parts.slice(n);
    if (rest.length === 0) {
      if (binding.value === undefined) throw new RefError(`@${token} has no default value; use @${token}.FIELD`);
      return binding.value;
    }
    if (rest.length > 1) throw new RefError(`@${token}: ${name} has no nested field ${rest.join(".")}`);
    const field = binding[rest[0] as string];
    if (field === undefined || typeof field === "object") throw new RefError(`@${token}: ${name} has no field ${rest[0]}`);
    return String(field);
  }
  throw new RefError(`unknown ref @${token}`);
}

export function substitute(text: string, refs: Refs): string {
  return text.replace(refPattern, (_m, token: string) => lookup(refs, token));
}

export function substituteDeep<T>(value: T, refs: Refs): T {
  if (typeof value === "string") return substitute(value, refs) as T;
  if (Array.isArray(value)) return value.map((v) => substituteDeep(v, refs)) as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = substituteDeep(v, refs);
    return out as T;
  }
  return value;
}

export function refTokens(text: string): string[] {
  return [...text.matchAll(refPattern)].map((m) => m[1] as string);
}

export function declaresRef(declared: Set<string>, token: string): boolean {
  const parts = token.split(".");
  for (let n = parts.length; n >= 1; n--) if (declared.has(parts.slice(0, n).join("."))) return true;
  return false;
}

export function fill(text: string, values: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (m, name: string) => values[name] ?? m);
}
