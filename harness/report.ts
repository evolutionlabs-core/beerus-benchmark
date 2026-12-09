import fs from "node:fs";
import path from "node:path";
import { barChart, lineChart, type HistoryRow } from "./charts.js";
import { resultsDir, repoRoot } from "./paths.js";
import type { ResultRow, Results } from "./results.js";

export const resultsStart = "<!-- results:start -->";
export const resultsEnd = "<!-- results:end -->";

export function slug(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "run";
}

export function folderName(r: Results): string {
  return `${r.started_at.slice(0, 10)}T${r.started_at.slice(11, 13)}${r.started_at.slice(14, 16)}-${slug(r.label)}`;
}

function cell(rows: ResultRow[]): string {
  if (rows.length === 0) return "";
  if (rows.length === 1) {
    const only = rows[0] as ResultRow;
    return only.invalid ? "⚠" : only.ungraded ? "?" : only.pass ? "✓" : "✗";
  }
  const graded = rows.filter((r) => !r.ungraded);
  const unsure = rows.length - graded.length;
  return `${graded.filter((r) => r.pass).length}/${graded.length}${unsure > 0 ? ` (+${unsure} ?)` : ""}`;
}

const percent = (rate: number): string => `${Math.round(rate * 1000) / 10}%`;

export function readme(r: Results): string {
  const lines: string[] = [];
  lines.push(`# ${r.label}`, "");
  lines.push(`- Date: ${r.started_at.slice(0, 10)}`, `- Beerus: ${r.beerus_version}`, `- Skill: ${r.skill ? "on" : "off"}`, `- Trials: ${r.trials}`, `- Benchmark commit: ${r.benchmark_git_sha}`, "");
  lines.push("![chart](chart.svg)", "");
  lines.push("## Totals", "", "| Agent | Model | Passed | Pass rate | Ungraded | Mean seconds | Mean tokens | Wrong calls |", "|---|---|---|---|---|---|---|---|");
  for (const t of r.totals) {
    const info = r.agents.find((a) => a.id === t.agent);
    lines.push(`| ${t.agent} | ${info?.model ?? ""} | ${t.passed}/${t.total} | ${percent(t.pass_rate)} | ${t.ungraded ?? 0} | ${t.mean_seconds} | ${t.mean_tokens} | ${t.wrong_calls} |`);
  }
  lines.push("");
  for (const t of r.totals) {
    const parts = (["train", "holdout"] as const).filter((k) => t.by_split?.[k]).map((k) => `${k === "train" ? "train" : "held out"} ${t.by_split[k]!.passed}/${t.by_split[k]!.total}`);
    if (parts.length > 0) lines.push(`- ${t.agent}: ${parts.join(", ")}`);
  }
  if (r.skill) {
    for (const t of r.totals.filter((x) => (x.skill_runs ?? 0) > 0)) {
      const notLoaded = r.results.filter((x) => x.agent === t.agent && !x.pass && x.skill_loaded === false).length;
      lines.push(`- ${t.agent}: the skill loaded in ${t.skill_loaded ?? 0} of ${t.skill_runs ?? 0} runs; ${notLoaded} failure${notLoaded === 1 ? "" : "s"} ran without it`);
    }
  }
  lines.push("", "## Cases", "", `| Case | ${r.agents.map((a) => a.id).join(" | ")} |`, `|---|${r.agents.map(() => "---").join("|")}|`);
  for (const c of r.cases) lines.push(`| ${c.id} ${c.title} | ${r.agents.map((a) => cell(r.results.filter((x) => x.agent === a.id && x.case === c.id))).join(" | ")} |`);
  const failed = r.results.filter((x) => !x.pass);
  lines.push("", "## Failures", "");
  if (failed.length === 0) lines.push("None.");
  for (const f of failed) lines.push(`- ${f.agent} ${f.case}${r.trials > 1 ? ` t${f.trial}` : ""}${f.ungraded ? " (ungraded)" : ""}${f.skill_loaded === false ? " (skill not loaded)" : ""}: ${f.failed_checks.length > 0 ? f.failed_checks.join(", ") : "no check failed"}`);
  lines.push("");
  return lines.join("\n");
}

export function writeRun(r: Results, root = resultsDir): string {
  const dir = path.join(root, folderName(r));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "results.json"), JSON.stringify(r, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, "chart.svg"), barChart(r));
  fs.writeFileSync(path.join(dir, "README.md"), readme(r));
  return dir;
}

export function readRuns(root = resultsDir): { folder: string; results: Results }[] {
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(root, e.name, "results.json")))
    .map((e) => ({ folder: e.name, results: JSON.parse(fs.readFileSync(path.join(root, e.name, "results.json"), "utf8")) as Results }))
    .filter((r) => r.results.kind === "run")
    .sort((a, b) => (a.folder < b.folder ? -1 : 1));
}

export function historyRows(runs: { results: Results }[]): HistoryRow[] {
  return runs.flatMap(({ results }) => results.totals.map((t) => ({ date: results.started_at.slice(0, 10), label: results.label, agent: t.agent, pass_rate: t.pass_rate, passed: t.passed, total: t.total })));
}

export function resultsSection(runs: { folder: string; results: Results }[]): string {
  const lines = [resultsStart, "## Results", ""];
  if (runs.length === 0) lines.push("No runs yet.");
  else {
    lines.push("![history](results/history.svg)", "");
    for (const { folder, results } of [...runs].reverse()) {
      const summary = results.totals.map((t) => `${t.agent} ${t.passed}/${t.total}`).join(", ");
      lines.push(`- [${results.started_at.slice(0, 10)} ${results.label}](results/${folder}/): ${summary}`);
    }
  }
  lines.push(resultsEnd);
  return lines.join("\n");
}

const newReadme = `# Beerus Benchmark

Measures how well coding agents (Claude Code, OpenCode, Codex) use the Beerus CLI on 25 real tasks, graded against a live stack.

\`\`\`bash
npm install
npm run bench -- validate
npm run bench -- run --agents claude-sonnet,codex-reserve --label "baseline"
\`\`\`

The tasks are in [CASES.md](CASES.md). How they run and are graded is in [SPEC.md](SPEC.md).

`;

export function updateReadme(file: string, section: string): void {
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : newReadme + section + "\n";
  const start = current.indexOf(resultsStart);
  const end = current.indexOf(resultsEnd);
  if (start === -1 || end === -1 || end < start) {
    fs.writeFileSync(file, `${current.trimEnd()}\n\n${section}\n`);
    return;
  }
  fs.writeFileSync(file, current.slice(0, start) + section + current.slice(end + resultsEnd.length));
}

export function rebuildHistory(root = resultsDir, readmeFile = path.join(repoRoot, "README.md")): void {
  const runs = readRuns(root);
  fs.mkdirSync(root, { recursive: true });
  const rows = historyRows(runs);
  fs.writeFileSync(path.join(root, "history.json"), JSON.stringify(rows, null, 2) + "\n");
  fs.writeFileSync(path.join(root, "history.svg"), lineChart(rows));
  updateReadme(readmeFile, resultsSection(runs));
}
