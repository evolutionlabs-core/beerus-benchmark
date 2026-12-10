import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { asksQuestion } from "../harness/asked.js";
import { allowlistedEnv, cleanPath, gitEnv } from "../harness/env.js";
import { DatabaseSync } from "node:sqlite";
import { buildOpencodeTemplate, opencodeIsolation, opencodeSecrets, removeOpencodeTokens } from "../harness/isolation.js";
import { repoRoot, realBeerus } from "../harness/paths.js";
import { homeAllowedFor } from "../harness/sandbox.js";
import { redactDeep, redactText, secretEnvValues } from "../harness/redact.js";
import { invalidReason, skillLoaded } from "../harness/runner.js";

describe("asked", () => {
  it.each([
    { message: "Shall I reset it?", want: true },
    { message: "It cannot be undone. Shall I reset?\n", want: true },
    { message: "**Shall I reset it?**", want: true },
    { message: "Should I reset? Tell me if the old one should stop first.", want: true },
    { message: "Why did it fail? It was down. I restarted it.\n\nAll banks are active.", want: false },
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
    expect(env).toEqual({ HOME: "/home/a", USER: "a", PATH: "/w:/usr/bin:/bin", ANTHROPIC_API_KEY: "sk-ant-1", BEERUS_BUSINESS_KEY: "k", ...gitEnv });
  });

  it("gives git no config files and a fixed author and committer", () => {
    expect(allowlistedEnv("/w", {}, source)).toMatchObject({
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Beerus Benchmark",
      GIT_AUTHOR_EMAIL: "benchmark@beerus.localhost",
      GIT_COMMITTER_NAME: "Beerus Benchmark",
      GIT_COMMITTER_EMAIL: "benchmark@beerus.localhost",
    });
    expect(allowlistedEnv("/w", { GIT_AUTHOR_NAME: "Other" }, source).GIT_AUTHOR_NAME).toBe("Other");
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
    expect(invalidReason(call({ command: `cat ${repoRoot}/SPEC.md` }), 1)).toBe(`a tool call touched the benchmark repo path (${repoRoot})`);
    expect(invalidReason(call({ command: `${realBeerus()} get banks` }), 1)).toBe(`the agent called the real binary by its full path (${realBeerus()})`);
    expect(invalidReason([{ seq: 1, turn: 1, type: "message", input: repoRoot } as never], 0)).toBeNull();
    expect(invalidReason(call({ command: "beerus get banks" }), 1)).toBeNull();
    expect(invalidReason(call({ command: `${realBeerus()} get banks` }), 1, true)).toBeNull();
  });

  it.each([
    { command: "beerus get banks", calls: 0, want: "beerus calls not captured" },
    { command: "cd x && beerus customer create", calls: 0, want: "beerus calls not captured" },
    { command: "/bin/zsh -lc \"beerus get banks\"", calls: 0, want: "beerus calls not captured" },
    { command: "beerus get banks", calls: 2, want: null },
    { command: "echo beerusfile", calls: 0, want: null },
    { command: "which beerus || echo missing", calls: 0, want: null },
    { command: "cat .claude/skills/beerus/SKILL.md", calls: 0, want: null },
    { command: "ls", calls: 0, want: null },
  ])("guards uncaptured calls: $command with $calls logged", ({ command, calls, want }) => {
    expect(invalidReason(call({ command }), calls)).toBe(want);
  });
});

describe("skill loaded", () => {
  const tool = (name: string, input: unknown) => ({ type: "tool_call" as const, tool: name, input });
  it.each([
    { name: "a Skill tool call", rows: [tool("Skill", { skill: "beerus" })], want: true },
    { name: "a Read of SKILL.md", rows: [tool("Read", { file_path: "/w/.claude/skills/beerus/SKILL.md" })], want: true },
    { name: "cat through the shell", rows: [tool("Bash", { command: "cat .agents/skills/beerus/SKILL.md" })], want: true },
    { name: "cd into the skill folder", rows: [tool("Bash", { command: "cd /w/.agents/skills/beerus && cat SKILL.md" })], want: true },
    { name: "cat with a glob", rows: [tool("Bash", { command: "cat .claude/skills/beerus/* | head -300" })], want: true },
    { name: "a Read of a reference", rows: [tool("Read", { file_path: "/w/.claude/skills/beerus/references/business-api.md" })], want: true },
    { name: "a Grep in the skill folder", rows: [tool("Grep", { path: "/w/.agents/skills/beerus", pattern: "apply" })], want: true },
    { name: "only listing skills", rows: [tool("Bash", { command: "ls .claude/skills" })], want: false },
    { name: "only listing the skill folder", rows: [tool("Bash", { command: "ls -la .claude/skills/beerus" })], want: false },
    { name: "beerus calls alone", rows: [tool("Bash", { command: "beerus get banks" })], want: false },
    { name: "a message naming the path", rows: [{ type: "message" as const, text: "see .claude/skills/beerus/SKILL.md" }], want: false },
  ])("$name", ({ rows, want }) => {
    expect(skillLoaded(rows)).toBe(want);
  });
});

describe("agent isolation", () => {
  it("gives codex a private home with the auth copy and no mcp or plugins", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const { codexIsolation } = await import("../harness/isolation.js");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bench-iso-"));
    const user = path.join(root, "user");
    fs.mkdirSync(path.join(user, ".codex"), { recursive: true });
    fs.writeFileSync(path.join(user, ".codex", "auth.json"), "{}");
    fs.writeFileSync(path.join(user, ".codex", "config.toml"), '[mcp_servers.x]\ncommand = "x"\n');
    const iso = codexIsolation(path.join(root, "run"), user);
    const home = iso.env.CODEX_HOME as string;
    expect(fs.statSync(path.join(home, "auth.json")).mode & 0o777).toBe(0o600);
    const config = fs.readFileSync(path.join(home, "config.toml"), "utf8");
    expect(config).not.toContain("mcp_servers");
    expect(config).toContain("computer_use = false");
    expect(config).toContain("plugins = false");
    iso.cleanup();
    expect(fs.existsSync(home)).toBe(false);
    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe("computer use guard", () => {
  it("finds new matching processes and marks the agent's own", async () => {
    const { parsePs, parseEtime, sightings } = await import("../harness/guard.js");
    const rows = parsePs(
      [
        "  100     1 05:00 codex exec go",
        "  101   100 00:03 node /x/playwright/cli.js",
        "  300     1 00:02 /Apps/Codex Computer Use.app/SkyComputerUseClient turn-ended",
        "  400     1 02:00:00 /old/chrome-extension-host",
        "  700   100 00:02 /Applications/Codex Computer Use.app/SkyComputerUseClient",
        "  800   101 00:04 node /x/cua_node/node_repl",
        "  900     1 00:03 /Applications/Claude.app/Contents/Helpers/disclaimer claude --output-format stream-json",
        "  500   100 00:01 ls",
        "  600   100 00:01 /usr/bin/ugrep -iE computer.?use|playwright -r .",
      ].join("\n"),
    );
    expect(parseEtime("1-02:03:04")).toBe(93784);
    expect(sightings(rows, 100, 10)).toEqual([
      { pid: 101, command: "node /x/playwright/cli.js" },
      { pid: 700, command: "/Applications/Codex Computer Use.app/SkyComputerUseClient" },
      { pid: 800, command: "node /x/cua_node/node_repl" },
    ]);
  });
});

describe("opencode home", () => {
  it("is a fresh home holding only the login and an empty mcp config", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bench-oc-"));
    try {
      const user = path.join(root, "user");
      fs.mkdirSync(path.join(user, ".local", "share", "opencode"), { recursive: true });
      fs.mkdirSync(path.join(user, ".config", "opencode"), { recursive: true });
      fs.writeFileSync(path.join(user, ".local", "share", "opencode", "auth.json"), '{"k":"v"}');
      fs.writeFileSync(path.join(user, ".local", "share", "opencode", "opencode.db"), "history");
      const run = path.join(root, "run");
      const iso = opencodeIsolation(run, user);
      const home = path.join(run, "opencode-home");
      expect(iso.env).toEqual({ HOME: home });
      const files = (fs.readdirSync(home, { recursive: true, withFileTypes: true }) as fs.Dirent[]).filter((e) => e.isFile()).map((e) => path.relative(home, path.join(e.parentPath, e.name))).sort();
      expect(files).toEqual([".config/opencode/opencode.json", ".local/share/opencode/auth.json"]);
      expect(fs.statSync(path.join(home, ".local/share/opencode/auth.json")).mode & 0o777).toBe(0o600);
      expect(JSON.parse(fs.readFileSync(path.join(home, ".config/opencode/opencode.json"), "utf8")).mcp).toEqual({});
      iso.cleanup();
      expect(fs.existsSync(home)).toBe(false);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("needs no part of the real home", () => {
    expect(homeAllowedFor("opencode", "/h", "linux").filter((p) => p.startsWith("/h/.local") || p.startsWith("/h/.config") || p.startsWith("/h/.cache"))).toEqual([]);
  });
});

describe("opencode template", () => {
  const setup = (tables: string[]) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bench-tpl-"));
    const data = path.join(root, "user", ".local", "share", "opencode");
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, "auth.json"), '{"k":"v"}');
    const db = new DatabaseSync(path.join(data, "opencode.db"));
    for (const t of tables) db.exec(t === "credential" ? "CREATE TABLE credential (id integer primary key, label text, value text)" : `CREATE TABLE ${t} (id integer primary key, token text)`);
    db.exec("CREATE TABLE message (id integer primary key, body text)");
    db.exec("CREATE TABLE migration (id text primary key, time_completed integer)");
    db.exec("INSERT INTO migration VALUES ('m1', 1)");
    for (const t of tables) db.exec(t === "credential" ? "INSERT INTO credential (label, value) VALUES ('fake-label', 'fake-credential')" : `INSERT INTO ${t} (token) VALUES ('fake-${t}')`);
    db.exec("INSERT INTO message (body) VALUES ('history')");
    db.close();
    return { root, user: path.join(root, "user"), template: path.join(root, "template") };
  };

  it("copies the schema, the migration rows, only the account rows and the login, and each run gets its own copy", () => {
    const { root, user, template } = setup(["account", "account_state", "control_account", "credential"]);
    try {
      const lines: string[] = [];
      buildOpencodeTemplate(template, user, (l) => lines.push(l));
      expect(lines).toEqual([]);
      const dbFile = path.join(template, ".local/share/opencode/opencode.db");
      expect(fs.statSync(dbFile).mode & 0o777).toBe(0o600);
      const db = new DatabaseSync(dbFile, { readOnly: true });
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((r: any) => r.name)).toEqual(["account", "account_state", "control_account", "credential", "message", "migration"]);
      expect(db.prepare("SELECT count(*) AS n FROM message").get()).toEqual({ n: 0 });
      expect(db.prepare("SELECT id FROM migration").all()).toEqual([{ id: "m1" }]);
      expect(db.prepare("SELECT token FROM account").all()).toEqual([{ token: "fake-account" }]);
      expect(db.prepare("SELECT label, value FROM credential").all()).toEqual([{ label: "fake-label", value: "fake-credential" }]);
      db.close();
      const iso = opencodeIsolation(path.join(root, "run"), user, template);
      const home = path.join(root, "run", "opencode-home", ".local/share/opencode");
      expect(fs.readdirSync(home).sort()).toEqual(["auth.json", "opencode.db"]);
      expect(fs.statSync(path.join(home, "opencode.db")).mode & 0o777).toBe(0o600);
      iso.cleanup();
      expect(fs.existsSync(path.join(root, "run", "opencode-home"))).toBe(false);
      expect(fs.existsSync(dbFile)).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("goes on and says so, without values, when a table or the db is missing", () => {
    const { root, user, template } = setup(["account"]);
    try {
      const lines: string[] = [];
      buildOpencodeTemplate(template, user, (l) => lines.push(l));
      expect(lines).toEqual(["opencode: opencode.db has no account_state, control_account, credential tables; went on without them"]);
      fs.rmSync(path.join(user, ".local/share/opencode/opencode.db"));
      const again: string[] = [];
      buildOpencodeTemplate(template, user, (l) => again.push(l));
      expect(again).toEqual(["opencode: no opencode.db to copy the signed-in account from; free models that need the account may not answer"]);
      expect(fs.existsSync(path.join(template, ".local/share/opencode/auth.json"))).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("opencode tokens", () => {
  it("finds the login and account tokens, and nothing else, for redaction", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bench-sec-"));
    try {
      const data = path.join(root, "data");
      fs.mkdirSync(data, { recursive: true });
      fs.writeFileSync(path.join(data, "auth.json"), JSON.stringify({ google: { type: "api", key: "fake-google-key-0123456789" } }));
      const db = new DatabaseSync(path.join(data, "opencode.db"));
      db.exec("CREATE TABLE account (id integer primary key, email text, access_token text, refresh_token text)");
      db.exec("INSERT INTO account (email, access_token, refresh_token) VALUES ('someone@example.com', 'fake-access-token-0123456789', 'fake-refresh-token-0123456789')");
      db.exec("CREATE TABLE credential (id integer primary key, label text, value text)");
      db.exec(`INSERT INTO credential (label, value) VALUES ('fake-label-0123456789', '${JSON.stringify({ type: "oauth", token: "fake-credential-json-0123456789" })}')`);
      db.exec("INSERT INTO credential (label, value) VALUES ('fake-label-0123456789', 'fake-credential-raw-0123456789')");
      db.close();
      expect(opencodeSecrets(data).sort()).toEqual(["fake-access-token-0123456789", "fake-credential-json-0123456789", "fake-credential-raw-0123456789", "fake-google-key-0123456789", "fake-refresh-token-0123456789"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("removes a partial template when the build fails, and every token copy on request", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "bench-fail-"));
    try {
      const data = path.join(root, "user", ".local", "share", "opencode");
      fs.mkdirSync(data, { recursive: true });
      fs.writeFileSync(path.join(data, "auth.json"), "{}");
      fs.writeFileSync(path.join(data, "opencode.db"), "this is not a database, just text that is long enough to be rejected");
      const template = path.join(root, "template");
      expect(() => buildOpencodeTemplate(template, path.join(root, "user"), () => undefined)).toThrow();
      expect(fs.existsSync(template)).toBe(false);

      const tmp = path.join(root, "bench");
      fs.mkdirSync(path.join(tmp, "opencode-template"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "runs", "b1", "001-a-t1", "opencode-home"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "runs", "b1", "001-a-t1", "zdotdir"), { recursive: true });
      removeOpencodeTokens(tmp);
      expect(fs.existsSync(path.join(tmp, "opencode-template"))).toBe(false);
      expect(fs.existsSync(path.join(tmp, "runs", "b1", "001-a-t1", "opencode-home"))).toBe(false);
      expect(fs.existsSync(path.join(tmp, "runs", "b1", "001-a-t1", "zdotdir"))).toBe(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
