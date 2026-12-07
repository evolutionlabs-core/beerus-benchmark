import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type pg from "pg";
import { benchTmp } from "./paths.js";
import { redactDeep } from "./redact.js";
import { run } from "./proc.js";

export async function exportBatch(db: pg.Client, id: string): Promise<string> {
  const runs = await db.query("SELECT * FROM runs WHERE batch_id = $1 ORDER BY id", [id]);
  if (runs.rowCount === 0) throw new Error(`no runs in batch ${id}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-export-"));
  const root = path.join(dir, id);
  fs.mkdirSync(root);
  try {
    for (const r of runs.rows) {
      const calls = await db.query("SELECT seq, turn, at, argv, exit_code, duration_ms, stdout, stderr FROM calls WHERE run_id = $1 ORDER BY seq", [r.id]);
      const trace = await db.query("SELECT seq, turn, type, body FROM traces WHERE run_id = $1 ORDER BY seq", [r.id]);
      fs.writeFileSync(path.join(root, `${r.id}.json`), JSON.stringify({ run: { id: r.id, case_id: r.case_id, agent_id: r.agent_id, trial: r.trial, exit: r.exit }, calls: redactDeep(calls.rows, []), trace: redactDeep(trace.rows, []) }, null, 2));
    }
    fs.mkdirSync(benchTmp, { recursive: true });
    const out = path.join(benchTmp, `${id}-traces.tar.gz`);
    const res = await run("tar", ["-czf", out, "-C", dir, id]);
    if (res.code !== 0) throw new Error(`tar exited ${res.code}: ${res.stderr.trim()}`);
    return out;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
