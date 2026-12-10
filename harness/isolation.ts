import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { benchTmp } from "./paths.js";

export type Isolation = { env: Record<string, string>; secrets: string[]; cleanup: () => void };

export const codexFeaturesOff = ["apps", "browser_use", "browser_use_external", "browser_use_full_cdp_access", "computer_use", "in_app_browser", "plugins", "remote_plugin", "hooks", "memories"];

export function codexConfig(): string {
  return ["[features]", ...codexFeaturesOff.map((f) => `${f} = false`), ""].join("\n");
}

export function codexIsolation(dir: string, userHome = os.homedir(), source = process.env.CODEX_HOME_USER): Isolation {
  const home = path.join(dir, "codex-home");
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(home, "config.toml"), codexConfig(), { mode: 0o600 });
  const auth = path.join(source ?? path.join(userHome, ".codex"), "auth.json");
  if (fs.existsSync(auth)) {
    fs.copyFileSync(auth, path.join(home, "auth.json"));
    fs.chmodSync(path.join(home, "auth.json"), 0o600);
  }
  return { env: { CODEX_HOME: home }, secrets: [], cleanup: () => fs.rmSync(home, { recursive: true, force: true }) };
}

const copiedTables = ["__drizzle_migrations", "migration", "kv"];
const accountTables = ["account", "account_state", "control_account", "credential"];

export const opencodeTemplate = (benchTmp: string): string => path.join(benchTmp, "opencode-template");

function opencodeData(home: string): string {
  return path.join(home, ".local", "share", "opencode");
}

export function buildOpencodeTemplate(template: string, userHome: string, log: (line: string) => void): void {
  fs.rmSync(template, { recursive: true, force: true });
  try {
    writeOpencodeTemplate(template, userHome, log);
  } catch (err) {
    fs.rmSync(template, { recursive: true, force: true });
    throw err;
  }
}

const tokenColumns = ["access_token", "refresh_token"];
const minSecretLength = 16;

function credentialStrings(value: unknown): string[] {
  if (typeof value !== "string") return stringsIn(value);
  try {
    return stringsIn(JSON.parse(value));
  } catch {
    return stringsIn(value);
  }
}

function stringsIn(value: unknown): string[] {
  if (typeof value === "string") return value.length >= minSecretLength ? [value] : [];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (value !== null && typeof value === "object") return Object.values(value).flatMap(stringsIn);
  return [];
}

export function opencodeSecrets(data: string): string[] {
  const out = new Set<string>();
  const auth = path.join(data, "auth.json");
  if (fs.existsSync(auth)) {
    try {
      for (const s of stringsIn(JSON.parse(fs.readFileSync(auth, "utf8")))) out.add(s);
    } catch {
      out.add(fs.readFileSync(auth, "utf8").trim());
    }
  }
  const dbFile = path.join(data, "opencode.db");
  if (fs.existsSync(dbFile)) {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      for (const table of ["account", "control_account"]) {
        const have = (db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((c) => c.name);
        for (const col of tokenColumns.filter((c) => have.includes(c))) {
          for (const row of db.prepare(`SELECT "${col}" AS v FROM "${table}"`).all() as { v: unknown }[]) for (const s of stringsIn(row.v)) out.add(s);
        }
      }
      const credentialColumns = (db.prepare('PRAGMA table_info("credential")').all() as { name: string }[]).map((c) => c.name);
      if (credentialColumns.includes("value")) {
        for (const row of db.prepare('SELECT "value" AS v FROM "credential"').all() as { v: unknown }[]) for (const s of credentialStrings(row.v)) out.add(s);
      }
    } finally {
      db.close();
    }
  }
  return [...out];
}

function writeOpencodeTemplate(template: string, userHome: string, log: (line: string) => void): void {
  const data = opencodeData(template);
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  const real = opencodeData(userHome);
  if (fs.existsSync(path.join(real, "auth.json"))) {
    fs.copyFileSync(path.join(real, "auth.json"), path.join(data, "auth.json"));
    fs.chmodSync(path.join(data, "auth.json"), 0o600);
  } else log("opencode: no auth.json to copy");
  const dbFile = path.join(real, "opencode.db");
  if (!fs.existsSync(dbFile)) {
    log("opencode: no opencode.db to copy the signed-in account from; free models that need the account may not answer");
    return;
  }
  const source = new DatabaseSync(dbFile, { readOnly: true });
  const target = new DatabaseSync(path.join(data, "opencode.db"));
  try {
    const defs = source.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, rowid").all() as { type: string; name: string; sql: string }[];
    for (const d of defs) target.exec(d.sql);
    const tables = new Set(defs.filter((d) => d.type === "table").map((d) => d.name));
    const missing = accountTables.filter((t) => !tables.has(t));
    for (const table of [...copiedTables, ...accountTables].filter((t) => tables.has(t))) {
      const rows = source.prepare(`SELECT * FROM "${table}"`).all() as Record<string, any>[];
      for (const row of rows) {
        const cols = Object.keys(row);
        target.prepare(`INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(",")}) VALUES (${cols.map(() => "?").join(",")})`).run(...cols.map((c) => row[c]));
      }
    }
    if (missing.length > 0) log(`opencode: opencode.db has no ${missing.join(", ")} table${missing.length === 1 ? "" : "s"}; went on without ${missing.length === 1 ? "it" : "them"}`);
  } finally {
    source.close();
    target.close();
  }
  fs.chmodSync(path.join(data, "opencode.db"), 0o600);
}

export function opencodeIsolation(dir: string, userHome = os.homedir(), template?: string): Isolation {
  const home = path.join(dir, "opencode-home");
  const data = opencodeData(home);
  const config = path.join(home, ".config", "opencode");
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  fs.mkdirSync(config, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(config, "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", mcp: {} }) + "\n");
  const cleanup = () => fs.rmSync(home, { recursive: true, force: true });
  let secrets: string[];
  try {
    if (template !== undefined && fs.existsSync(opencodeData(template))) {
      for (const name of fs.readdirSync(opencodeData(template))) {
        fs.copyFileSync(path.join(opencodeData(template), name), path.join(data, name));
        fs.chmodSync(path.join(data, name), 0o600);
      }
    } else {
      const auth = path.join(opencodeData(userHome), "auth.json");
      if (fs.existsSync(auth)) {
        fs.copyFileSync(auth, path.join(data, "auth.json"));
        fs.chmodSync(path.join(data, "auth.json"), 0o600);
      }
    }
    secrets = opencodeSecrets(data);
  } catch (err) {
    cleanup();
    throw err;
  }
  return { env: { HOME: home }, secrets, cleanup };
}

export function isolate(cli: string, dir: string): Isolation {
  if (cli === "codex") return codexIsolation(dir);
  if (cli === "opencode") return opencodeIsolation(dir, os.homedir(), opencodeTemplate(benchTmp));
  return { env: {}, secrets: [], cleanup: () => undefined };
}

export function removeOpencodeTokens(benchTmp: string): void {
  fs.rmSync(opencodeTemplate(benchTmp), { recursive: true, force: true });
  const runs = path.join(benchTmp, "runs");
  if (!fs.existsSync(runs)) return;
  for (const batch of fs.readdirSync(runs)) {
    const dir = path.join(runs, batch);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const run of fs.readdirSync(dir)) fs.rmSync(path.join(dir, run, "opencode-home"), { recursive: true, force: true });
  }
}
