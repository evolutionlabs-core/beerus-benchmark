import { realBeerus } from "./paths.js";
import { run, sleep, type Result } from "./proc.js";

const repairing = /is repairing, so it cannot do this now/;
const repairWaitMs = 90000;
const repairRetryMs = 2000;

export class BeerusError extends Error {
  constructor(message: string, readonly result?: Result) {
    super(message);
  }
}

export function cleanEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra };
  delete env.BEERUS_DIR;
  return env;
}

export class Beerus {
  constructor(readonly workspace: string) {}

  run(args: string[], opts: { input?: string; timeoutMs?: number } = {}): Promise<Result> {
    return run(realBeerus(), args, { cwd: this.workspace, env: cleanEnv(), input: opts.input, timeoutMs: opts.timeoutMs ?? 300000 });
  }

  async ok(args: string[], opts: { input?: string; timeoutMs?: number } = {}): Promise<Result> {
    const deadline = Date.now() + repairWaitMs;
    let res = await this.run(args, opts);
    while (res.code !== 0 && repairing.test(res.stderr) && Date.now() < deadline) {
      await sleep(repairRetryMs);
      res = await this.run(args, opts);
    }
    if (res.code !== 0) throw new BeerusError(`beerus ${args.join(" ")} exited ${res.code}: ${(res.stderr || res.stdout).trim()}`, res);
    return res;
  }

  async json<T = unknown>(args: string[]): Promise<T> {
    const res = await this.ok([...args, "--json"]);
    try {
      return JSON.parse(res.stdout) as T;
    } catch (err) {
      throw new BeerusError(`beerus ${args.join(" ")} printed bad JSON: ${(err as Error).message}`, res);
    }
  }

  async jsonPlain<T = unknown>(args: string[]): Promise<T> {
    const res = await this.ok(args);
    try {
      return JSON.parse(res.stdout) as T;
    } catch (err) {
      throw new BeerusError(`beerus ${args.join(" ")} printed bad JSON: ${(err as Error).message}`, res);
    }
  }

  async listAll<T>(args: string[]): Promise<T[]> {
    const out: T[] = [];
    let cursor = "";
    for (;;) {
      const page = await this.json<{ data: T[]; next_cursor?: string }>([...args, "--limit", "1000", ...(cursor ? ["--cursor", cursor] : [])]);
      out.push(...page.data);
      if (!page.next_cursor) return out;
      cursor = page.next_cursor;
    }
  }
}
