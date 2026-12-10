import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CliAgent, crashLine, isCrash, stdoutError } from "../harness/agents/cli.js";
import type { TurnRequest } from "../harness/agents/types.js";

const quiet = { exitCode: 1, timedOut: false, rows: [], finalMessage: "", error: undefined };

describe("an agent that crashed at start", () => {
  it.each([
    { name: "fast exit, nothing said", result: quiet, ms: 1200, want: true },
    { name: "exit 0", result: { ...quiet, exitCode: 0 }, ms: 1200, want: false },
    { name: "too slow", result: quiet, ms: 10000, want: false },
    { name: "timed out", result: { ...quiet, timedOut: true }, ms: 1200, want: false },
    { name: "made a tool call", result: { ...quiet, rows: [{ type: "tool_call" as const }] }, ms: 1200, want: false },
    { name: "wrote a reply", result: { ...quiet, finalMessage: "hi" }, ms: 1200, want: false },
    { name: "beerus was called", result: quiet, ms: 1200, want: false, called: true },
    { name: "could not start", result: { ...quiet, error: "spawn failed" }, ms: 5, want: false },
  ])("$name", ({ result, ms, want, called }) => {
    expect(isCrash(result, ms, called === true)).toBe(want);
  });

  it("reads the error an agent printed on stdout", () => {
    expect(stdoutError('noise\n{"type":"error","error":{"type":"provider.no-route","message":"Model unavailable: m"}}\n')).toBe("provider.no-route: Model unavailable: m");
    expect(stdoutError('{"type":"text"}')).toBe("");
  });

  it("names the first line of the error", () => {
    expect(crashLine({ exitCode: 1, stderr: "\n  provider.no-route: Model unavailable\nstack\n" })).toBe("provider.no-route: Model unavailable");
    expect(crashLine({ exitCode: 3, stderr: "" })).toBe("exit 3");
  });
});

describe("retrying a crashed turn", () => {
  let dir = "";
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-crash-"));
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const agent = (script: string) => new CliAgent({ id: "a", cli: "claude", model: "m", run: ["sh", "-c", script, "x"], resume: ["sh", "-c", script, "x"] });
  const req = (): TurnRequest => ({ prompt: "p", turn: 1, workspace: dir, env: process.env, timeoutMs: 20000, sandbox: [] });
  const reply = `echo '{"type":"result","result":"hello","session_id":"s1"}'`;

  it("runs the turn again once and keeps the second answer", async () => {
    const counter = path.join(dir, "first");
    const result = await agent(`if [ ! -f ${counter} ]; then touch ${counter}; echo 'provider.no-route' >&2; exit 1; fi; ${reply}`).runTurn(req());
    expect(result.crash).toBeUndefined();
    expect(result.exitCode).toBe(0);
    expect(result.finalMessage).toBe("hello");
  });

  it("does not run the turn again once beerus was called", async () => {
    const counter = path.join(dir, "called");
    const result = await agent(`echo x >> ${counter}; echo boom >&2; exit 1`).runTurn({ ...req(), calledBeerus: () => true });
    expect(result.crash).toBeUndefined();
    expect(fs.readFileSync(counter, "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("reports a crash when the second try fails too", async () => {
    const counter = path.join(dir, "count");
    const result = await agent(`echo x >> ${counter}; echo 'provider.no-route: Model unavailable' >&2; exit 1`).runTurn(req());
    expect(result.crash).toBe("agent crashed: provider.no-route: Model unavailable");
    expect(fs.readFileSync(counter, "utf8").trim().split("\n")).toHaveLength(2);
  });
});
