import fs from "node:fs";
import path from "node:path";
import { resultsDir, runsRoot } from "./paths.js";
import { counted, type ResultRow, type Results } from "./results.js";

export function slug(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "run";
}

export function folderName(r: Pick<Results, "started_at" | "label">): string {
  return `${r.started_at.slice(0, 10)}T${r.started_at.slice(11, 13)}${r.started_at.slice(14, 16)}-${slug(r.label)}`;
}

function cell(rows: ResultRow[]): string {
  if (rows.length === 0) return "";
  if (rows.length === 1) {
    const only = rows[0] as ResultRow;
    return only.error ? "E" : only.invalid ? "⚠" : only.ungraded ? "?" : only.pass ? "✓" : "✗";
  }
  const graded = rows.filter(counted);
  const left = rows.length - graded.length;
  return `${graded.filter((r) => r.pass).length}/${graded.length}${left > 0 ? ` (+${left} not counted)` : ""}`;
}

const percent = (rate: number): string => `${Math.round(rate * 1000) / 10}%`;

export function failures(row: ResultRow): string {
  const failed = Object.entries(row.checks).filter(([, ok]) => !ok).map(([name]) => name);
  if (row.invalid_reason !== null) failed.push(`invalid: ${row.invalid_reason}`);
  return failed.length > 0 ? failed.join(", ") : "no check failed";
}

export function readme(r: Results): string {
  const lines: string[] = [];
  lines.push(`# ${r.label}`, "");
  lines.push(`- Date: ${r.started_at.slice(0, 10)}`, `- Beerus: ${r.beerus_version}`, `- Skill: ${r.skill_sha ?? "off"}`, `- Cases: ${r.cases_sha ?? "unknown"}`, `- Trials: ${r.trials}`, `- Benchmark commit: ${r.benchmark_git_sha}`, "");
  lines.push("## Totals", "", "Ungraded, invalid and harness-error runs are left out of the pass rate.", "", "| Agent | Model | Passed | Pass rate | Ungraded | Invalid | Errors | Mean seconds | Mean tokens | Wrong calls |", "|---|---|---|---|---|---|---|---|---|---|");
  for (const t of r.totals) {
    const info = r.agents.find((a) => a.id === t.agent);
    lines.push(`| ${t.agent} | ${info?.model ?? ""} | ${t.passed}/${t.total} | ${percent(t.pass_rate)} | ${t.ungraded} | ${t.invalid} | ${t.errors} | ${t.mean_seconds} | ${t.mean_tokens} | ${t.wrong_calls} |`);
  }
  lines.push("");
  for (const t of r.totals) {
    const parts = (["train", "holdout"] as const).filter((k) => t.by_split[k]).map((k) => `${k === "train" ? "train" : "held out"} ${t.by_split[k]!.passed}/${t.by_split[k]!.total}`);
    if (parts.length > 0) lines.push(`- ${t.agent}: ${parts.join(", ")}`);
  }
  for (const t of r.totals.filter((x) => x.skill_runs > 0)) {
    const notLoaded = r.results.filter((x) => x.agent === t.agent && !x.pass && x.skill_loaded === false).length;
    lines.push(`- ${t.agent}: the skill loaded in ${t.skill_loaded} of ${t.skill_runs} runs; ${notLoaded} failure${notLoaded === 1 ? "" : "s"} ran without it`);
  }
  lines.push("", "## Cases", "", `| Case | ${r.agents.map((a) => a.id).join(" | ")} |`, `|---|${r.agents.map(() => "---").join("|")}|`);
  for (const c of r.cases) lines.push(`| ${c.id} ${c.title} | ${r.agents.map((a) => cell(r.results.filter((x) => x.agent === a.id && x.case === c.id))).join(" | ")} |`);
  const failed = r.results.filter((x) => !x.pass);
  lines.push("", "## Failures", "");
  if (failed.length === 0) lines.push("None.");
  for (const f of failed) lines.push(`- ${f.agent} ${f.case}${r.trials > 1 ? ` t${f.trial}` : ""}${f.error ? " (harness error)" : f.ungraded ? " (ungraded)" : ""}${f.skill_loaded === false ? " (skill not loaded)" : ""}: ${failures(f)}`);
  const invalid = r.results.filter((x) => x.invalid);
  lines.push("", "## Invalid runs", "");
  if (invalid.length === 0) lines.push("None.");
  else lines.push(`${invalid.length} run${invalid.length === 1 ? "" : "s"} not scored. Each is listed with its reason.`, "");
  for (const f of invalid) lines.push(`- ${f.agent} ${f.case}${r.trials > 1 ? ` t${f.trial}` : ""}: ${f.invalid_reason ?? "no reason recorded"}`);
  lines.push("");
  return lines.join("\n");
}

export function writeRun(r: Results, root = resultsDir): string {
  const dir = path.join(root, folderName(r));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify(r, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, "README.md"), readme(r));
  const skill = path.join(runsRoot, r.batch_id, "skill");
  if (r.skill_sha !== null && fs.existsSync(skill)) fs.cpSync(skill, path.join(dir, "skill"), { recursive: true });
  else if (r.skill_sha !== null) console.warn(`bench: the skill snapshot ${r.skill_sha} is gone from ${skill}; ${dir} has no skill/ copy`);
  const feedback = path.join(dir, "feedback.json");
  if (!fs.existsSync(feedback)) fs.writeFileSync(feedback, JSON.stringify(Object.fromEntries(r.cases.map((c) => [c.id, ""])), null, 2) + "\n");
  return dir;
}
