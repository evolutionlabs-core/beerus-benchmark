export type Reply = { status: number; body: unknown; text: string };

export function loopback(url: string): { url: string; host?: string } {
  const u = new URL(url);
  if (!u.hostname.endsWith(".localhost")) return { url };
  const host = u.host;
  u.hostname = "127.0.0.1";
  return { url: u.toString(), host };
}

export async function request(method: string, url: string, opts: { key?: string; body?: unknown; headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<Reply> {
  const target = loopback(url);
  const headers: Record<string, string> = { ...opts.headers, ...(target.host ? { Host: target.host } : {}) };
  if (opts.key) headers.Authorization = `Bearer ${opts.key}`;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(target.url, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 20000),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, body, text };
}
