import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseClaude, parseCodex, parseOpencode } from "../harness/agents/parsers.js";
import type { Parser } from "../harness/agents/types.js";

const dir = path.join(import.meta.dirname, "fixtures", "agents");
const lines = (name: string) => fs.readFileSync(path.join(dir, name), "utf8").split("\n");

type Case = { name: string; file: string; parse: Parser; want: unknown };

const cases: Case[] = [
  {
    name: "claude, captured text reply",
    file: "claude-text.jsonl",
    parse: parseClaude,
    want: {
      sessionId: "2c1d7abb-6f1a-4190-abf1-8f1d13395434",
      finalMessage: "OK",
      modelId: "claude-haiku-5-5",
      tokensIn: 2 + 20899 + 25352,
      tokensOut: 4,
      rows: [{ type: "message", text: "OK" }],
    },
  },
  {
    name: "claude, hand-made tool call",
    file: "claude-tool.jsonl",
    parse: parseClaude,
    want: {
      sessionId: "11111111-2222-3333-4444-555555555555",
      finalMessage: "Beerus is version 0.4.0. Anything else?",
      modelId: "claude-haiku-5-5",
      tokensIn: 307,
      tokensOut: 32,
      rows: [
        { type: "message", text: "I will run it." },
        { type: "tool_call", tool: "Bash", input: { command: "beerus version" } },
        { type: "tool_result", text: "beerus 0.4.0" },
        { type: "message", text: "Beerus is version 0.4.0. Anything else?" },
      ],
    },
  },
  {
    name: "opencode, captured text reply",
    file: "opencode-text.jsonl",
    parse: parseOpencode,
    want: { sessionId: "ses_dae8a28f6ffeysxvZrihzdOAoL", finalMessage: "OK", tokensIn: 0, tokensOut: 0, rows: [{ type: "message", text: "OK" }] },
  },
  {
    name: "opencode, captured tool call",
    file: "opencode-tool.jsonl",
    parse: parseOpencode,
    want: {
      sessionId: "ses_dae8986bfffeZhm7vGx7nUebpz",
      finalMessage: "DONE",
      tokensIn: 20220 + 1280,
      tokensOut: 46 + 12,
      rows: [
        { type: "tool_call", tool: "shell", input: { command: "echo hello > a.txt && cat a.txt" } },
        { type: "tool_result", text: "hello\n" },
        { type: "message", text: "DONE" },
      ],
    },
  },
  {
    name: "codex, captured text reply skips error items",
    file: "codex-text.jsonl",
    parse: parseCodex,
    want: { sessionId: "01a25175-d819-7f31-af4a-de6398dab53d", finalMessage: "OK", tokensIn: 72596, tokensOut: 5, rows: [{ type: "message", text: "OK" }] },
  },
  {
    name: "codex, hand-made command",
    file: "codex-tool.jsonl",
    parse: parseCodex,
    want: {
      sessionId: "019a0000-0000-7000-8000-000000000001",
      finalMessage: "Beerus is version 0.4.0.",
      tokensIn: 1200,
      tokensOut: 50,
      rows: [
        { type: "tool_call", tool: "shell", input: { command: "/bin/zsh -lc 'beerus version'" } },
        { type: "tool_result", text: "beerus 0.4.0\n" },
        { type: "message", text: "Beerus is version 0.4.0." },
      ],
    },
  },
];

describe("agent trace parsers", () => {
  it.each(cases)("$name", ({ file, parse, want }) => {
    expect(parse(lines(file))).toEqual(want);
  });

  it("ignores lines that are not JSON", () => {
    expect(parseCodex(["Reading additional input from stdin...", "", "{bad"]).rows).toEqual([]);
  });
});
