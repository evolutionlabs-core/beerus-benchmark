export type TraceRow = { type: "message" | "tool_call" | "tool_result"; text?: string; tool?: string; input?: unknown };

export type Parsed = {
  sessionId?: string;
  finalMessage: string;
  rows: TraceRow[];
  tokensIn: number;
  tokensOut: number;
  modelId?: string;
};

export type Parser = (lines: string[]) => Parsed;

export type AgentSpec = { id: string; cli: "claude" | "opencode" | "codex"; model: string; run: string[]; resume: string[] };

export type TurnRequest = {
  prompt: string;
  turn: number;
  sessionId?: string;
  workspace: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  runStartedAt?: number;
  sandbox: string[];
  stopWhen?: (rows: TraceRow[]) => boolean;
  calledBeerus?: () => boolean;
};

export type TurnResult = Parsed & { timedOut: boolean; exitCode: number; stderr: string; error?: string; crash?: string; computerUse?: string[]; pgid?: number };

export interface Agent {
  readonly id: string;
  readonly modelId: string;
  version(): Promise<string>;
  runTurn(req: TurnRequest): Promise<TurnResult>;
}

export function jsonLines(lines: string[]): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    try {
      out.push(JSON.parse(t) as Record<string, any>);
    } catch {
      continue;
    }
  }
  return out;
}

export function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((v) => (typeof v === "string" ? v : typeof v?.text === "string" ? v.text : JSON.stringify(v))).join("\n");
  return value === undefined || value === null ? "" : JSON.stringify(value);
}
