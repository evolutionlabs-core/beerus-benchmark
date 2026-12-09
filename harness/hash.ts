import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function treeHash(dirs: string[]): string {
  const h = crypto.createHash("sha256");
  for (const dir of [...dirs].sort()) {
    const files = (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort();
    for (const f of files) h.update(`${path.basename(dir)}/${f}\0`).update(fs.readFileSync(path.join(dir, f))).update("\0");
  }
  return h.digest("hex").slice(0, 12);
}
