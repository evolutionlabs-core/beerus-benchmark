import fs from "node:fs";
import path from "node:path";
import { initPortFlags, wrapperDir } from "./paths.js";

export type WrapperConfig = { realBinary: string; callsFile: string; pidsFile: string; initFlags: string[] };

export function renderWrapper(config: WrapperConfig): string {
  const template = fs.readFileSync(path.join(wrapperDir, "beerus"), "utf8");
  const marker = "/*CONFIG*/ null";
  if (!template.includes(marker)) throw new Error("the wrapper template has no config marker");
  return template.replace(marker, JSON.stringify(config));
}

export function installWrapper(dir: string, config: Omit<WrapperConfig, "initFlags">): string {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"commonjs"}\n');
  const target = path.join(dir, "beerus");
  fs.writeFileSync(target, renderWrapper({ ...config, initFlags: initPortFlags() }), { mode: 0o755 });
  fs.chmodSync(target, 0o755);
  return target;
}
