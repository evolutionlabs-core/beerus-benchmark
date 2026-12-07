import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type Isolation = { env: Record<string, string>; cleanup: () => void };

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
  return { env: { CODEX_HOME: home }, cleanup: () => fs.rmSync(home, { recursive: true, force: true }) };
}

export function opencodeIsolation(dir: string): Isolation {
  const config = path.join(dir, "opencode-config");
  fs.mkdirSync(path.join(config, "opencode"), { recursive: true });
  fs.writeFileSync(path.join(config, "opencode", "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", mcp: {} }) + "\n");
  return { env: { XDG_CONFIG_HOME: config }, cleanup: () => fs.rmSync(config, { recursive: true, force: true }) };
}

export function isolate(cli: string, dir: string): Isolation {
  if (cli === "codex") return codexIsolation(dir);
  if (cli === "opencode") return opencodeIsolation(dir);
  return { env: {}, cleanup: () => undefined };
}
