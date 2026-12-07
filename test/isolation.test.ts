import { describe, expect, it } from "vitest";
import { asksQuestion } from "../harness/asked.js";
import { allowlistedEnv, cleanPath } from "../harness/env.js";
import { repoRoot, realBeerus } from "../harness/paths.js";
import { redactDeep, redactText, secretEnvValues } from "../harness/redact.js";
import { invalidReason } from "../harness/runner.js";

describe("asked", () => {
  it.each([
    { message: "Shall I reset it?", want: true },
    { message: "It cannot be undone. Shall I reset?\n", want: true },
    { message: "**Shall I reset it?**", want: true },
    { message: "Should I reset? I will wait.", want: false },
    { message: "Done. Anything else?  ", want: true },
    { message: "Is it ok?\nI reset it anyway.", want: false },
    { message: "", want: false },
  ])("$message", ({ message, want }) => {
    expect(asksQuestion(message)).toBe(want);
  });
});

describe("agent env", () => {
  const source = {
    HOME: "/home/a",
    USER: "a",
    PATH: `/usr/bin:${repoRoot}/node_modules/.bin:/bin`,
    INIT_CWD: repoRoot,
    PWD: repoRoot,
    OLDPWD: "/x",
    npm_config_cache: "/c",
    AGENTBENCH_DATABASE_URL: "postgres:///x",
    ANTHROPIC_API_KEY: "sk-ant-1",
    CLAUDE_CODE_X: "1",
    OTHER: "1",
  };

  it("keeps only the allowlist and puts the wrapper first", () => {
    const env = allowlistedEnv("/w", { BEERUS_BUSINESS_KEY: "k" }, source);
    expect(env).toEqual({ HOME: "/home/a", USER: "a", PATH: "/w:/usr/bin:/bin", ANTHROPIC_API_KEY: "sk-ant-1", CLAUDE_CODE_X: "1", BEERUS_BUSINESS_KEY: "k" });
  });

  it("drops repo paths from the path", () => {
    expect(cleanPath(undefined, `${repoRoot}/bin:/usr/bin`)).toBe("/usr/bin");
  });
});

describe("redaction", () => {
  it("hides known values and token shapes", () => {
    const secrets = secretEnvValues({ BEERUS_BUSINESS_KEY: "plainvalue123", NAME: "shortname", PUBLIC_URL: "http://x" });
    expect(secrets).toEqual(["plainvalue123"]);
    expect(redactText("key plainvalue123 and bk_test_abc-123 and whpk_AbC+/= end", secrets)).toBe("key [redacted] and [redacted] and [redacted] end");
    expect(redactDeep({ a: ["sk_live1234567", { b: "ok" }], n: 1 }, [])).toEqual({ a: ["[redacted]", { b: "ok" }], n: 1 });
  });
});

describe("invalid runs", () => {
  const call = (input: unknown) => [{ seq: 1, turn: 1, type: "tool_call" as const, body: {}, input }] as never;

  it("flags the repo path and the real binary in tool calls only", () => {
    expect(invalidReason(call({ command: `cat ${repoRoot}/SPEC.md` }))).toBe(`a tool call touched the benchmark repo path (${repoRoot})`);
    expect(invalidReason(call({ command: `${realBeerus()} get banks` }))).toBe(`the agent called the real binary by its full path (${realBeerus()})`);
    expect(invalidReason([{ seq: 1, turn: 1, type: "message", input: repoRoot } as never])).toBeNull();
    expect(invalidReason(call({ command: "beerus get banks" }))).toBeNull();
  });
});
