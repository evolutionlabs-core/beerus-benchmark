import fs from "node:fs";
import path from "node:path";
import { alive } from "./proc.js";

export const lockName = "batch.lock";

export function acquireLock(dir: string, pid = process.pid): () => void {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, lockName);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(file, `${pid}\n`, { flag: "wx", mode: 0o600 });
      return () => {
        if (fs.existsSync(file) && fs.readFileSync(file, "utf8").trim() === String(pid)) fs.rmSync(file, { force: true });
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    const holder = Number(fs.readFileSync(file, "utf8").trim());
    if (Number.isInteger(holder) && holder > 0 && alive(holder)) throw new Error(`another batch (pid ${holder}) is running in ${dir}; wait for it or stop it`);
    fs.rmSync(file, { force: true });
  }
  throw new Error(`could not take the batch lock ${file}`);
}
