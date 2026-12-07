import fs from "node:fs";
import path from "node:path";
import type { Results } from "./results.js";

export function loadResultsFile(target: string): Results {
  const file = fs.existsSync(target) && fs.statSync(target).isDirectory() ? path.join(target, "results.json") : target;
  if (!fs.existsSync(file)) throw new Error(`no results at ${target}`);
  return JSON.parse(fs.readFileSync(file, "utf8")) as Results;
}

function passes(r: Results, agent: string): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const row of r.results.filter((x) => x.agent === agent)) out.set(row.case, (out.get(row.case) ?? true) && row.pass);
  return out;
}

export function compare(a: Results, b: Results, markdown: boolean): string {
  const lines: string[] = [];
  const shared = a.totals.filter((t) => b.totals.some((u) => u.agent === t.agent));
  if (markdown) lines.push(`# ${a.label} → ${b.label}`, "");
  if (shared.length === 0) lines.push("No agent appears in both runs.");
  for (const before of shared) {
    const after = b.totals.find((u) => u.agent === before.agent);
    if (after === undefined) continue;
    const pa = passes(a, before.agent);
    const pb = passes(b, before.agent);
    const both = [...pa.keys()].filter((c) => pb.has(c)).sort();
    const gained = both.filter((c) => pa.get(c) === false && pb.get(c) === true);
    const lost = both.filter((c) => pa.get(c) === true && pb.get(c) === false);
    const totals = `${before.passed}/${before.total} (${Math.round(before.pass_rate * 1000) / 10}%) → ${after.passed}/${after.total} (${Math.round(after.pass_rate * 1000) / 10}%)`;
    if (markdown) {
      lines.push(`## ${before.agent}`, "", `Totals: ${totals}`, "", `- fail → pass: ${gained.join(", ") || "none"}`, `- pass → fail: ${lost.join(", ") || "none"}`, "");
    } else {
      lines.push(`${before.agent}`, `  fail -> pass: ${gained.join(", ") || "none"}`, `  pass -> fail: ${lost.join(", ") || "none"}`, `  totals: ${totals.replace(/→/g, "->")}`);
    }
  }
  return lines.join("\n");
}
