export function nairaToMinor(value: string | number): bigint {
  const text = String(value).trim().replace(/,/g, "");
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) throw new Error(`bad naira amount ${JSON.stringify(text)}`);
  const minor = BigInt(m[2] as string) * 100n + BigInt((m[3] ?? "").padEnd(2, "0") || "0");
  return m[1] === "-" ? -minor : minor;
}

export function minorToNaira(minor: bigint | number): string {
  const v = BigInt(minor);
  const abs = v < 0n ? -v : v;
  return `${v < 0n ? "-" : ""}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
}
