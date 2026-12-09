import type pg from "pg";
import type { Judge } from "../grader/answer.js";
import { gradeRun, verdictWord, type Collected, type Grade } from "../grader/grade.js";
import type { Case } from "./cases.js";
import { loadCalls, upsertGrade } from "./db.js";
import type { Bindings } from "./fixture.js";

export async function regrade(db: pg.Client, batch: string, cases: Case[], judge: Judge | undefined, log: (line: string) => void): Promise<Grade[]> {
  const rows = await db.query("SELECT id, case_id, bindings, collected FROM runs WHERE batch_id = $1 ORDER BY id", [batch]);
  if (rows.rowCount === 0) throw new Error(`no runs in batch ${batch}`);
  const out: Grade[] = [];
  for (const r of rows.rows) {
    const c = cases.find((x) => x.id === r.case_id);
    if (!c) throw new Error(`run ${r.id} is for case ${r.case_id}, which is not in the cases folder`);
    const grade = await gradeRun({ input: c.input, gold: c.gold, collected: r.collected as Collected, calls: await loadCalls(db, r.id), bindings: r.bindings as Bindings, judge });
    await upsertGrade(db, r.id, grade);
    out.push(grade);
    log(`${r.id} ${verdictWord(grade)}`);
  }
  return out;
}
