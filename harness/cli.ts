import fs from "node:fs";
import path from "node:path";
import { claudeJudge } from "../grader/answer.js";
import { cliAgents } from "./agents/index.js";
import { runBatch, type Kind, type Outcome } from "./batch.js";
import { inSplit, loadCases, validateAll } from "./cases.js";
import { connect } from "./db.js";
import { agentsFile, defaultCasesDir, resultsDir } from "./paths.js";
import { regrade } from "./regrade.js";
import { compare, loadResultsFile } from "./compare.js";
import { folderName, writeRun } from "./report.js";
import { loadResults } from "./results.js";
import { assertNoGlobalBeerusSkill } from "./runner.js";
import { loadQueries, runTriggers, triggerText } from "./trigger.js";

type Flags = { positional: string[]; values: Record<string, string>; bools: Set<string> };

const valueFlags = new Set(["agents", "cases", "split", "trials", "cases-dir", "label", "workers", "runs"]);
const defaultWorkers = 4;
const boolFlags = new Set(["skill"]);

function parseFlags(args: string[]): Flags {
  const out: Flags = { positional: [], values: {}, bools: new Set() };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) {
      out.positional.push(a);
      continue;
    }
    const name = a.slice(2);
    if (boolFlags.has(name)) out.bools.add(name);
    else if (valueFlags.has(name)) {
      const v = args[++i];
      if (v === undefined) throw new Error(`--${name} needs a value`);
      out.values[name] = v;
    } else throw new Error(`unknown flag ${a}`);
  }
  return out;
}

const usage = `usage: npm run bench -- COMMAND
  validate [--cases-dir DIR]
  run --agents A,B --label TEXT [--cases 001-030] [--split train|holdout] [--trials N] [--workers N] [--skill] [--cases-dir DIR]
  oracle [--cases ...] [--split train|holdout] [--workers N] [--cases-dir DIR]
  noop [--cases ...] [--workers N] [--cases-dir DIR]
  grade BATCH_ID [--cases-dir DIR]
  report BATCH_ID [--cases-dir DIR]
  compare RUN_A RUN_B
  trigger --agents A,B --label TEXT [--runs 3] [--workers N]`;

function workerCount(value: string | undefined): number {
  if (value === undefined) return defaultWorkers;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 20) throw new Error(`--workers must be a whole number from 1 to 20, not ${value}`);
  return n;
}

function summarise(kind: Kind, outcomes: Outcome[]): number {
  const broken = outcomes.filter((o) => o.broken);
  const invalid = broken.filter((o) => o.grade.invalid);
  const errors = broken.filter((o) => !o.grade.invalid);
  const sound = outcomes.filter((o) => !o.broken);
  const wrong = sound.filter((o) => (kind === "noop" ? o.grade.pass : !o.grade.pass));
  const word = kind === "noop" ? "passed but must fail" : "failed";
  const extra = [invalid.length > 0 ? `${invalid.length} invalid` : "", errors.length > 0 ? `${errors.length} harness ${errors.length === 1 ? "error" : "errors"}` : ""].filter(Boolean);
  console.log(`\n${outcomes.length} run(s), ${wrong.length} ${kind === "run" ? "failed" : word}${extra.length > 0 ? `, ${extra.join(", ")}` : ""}`);
  for (const o of wrong) console.log(`  ${o.caseId} ${o.agentId} t${o.trial}`);
  for (const o of invalid) console.log(`  ${o.caseId} ${o.agentId} t${o.trial} is invalid: ${o.grade.invalid_reason ?? "no reason recorded"}`);
  for (const o of errors) console.log(`  ${o.caseId} ${o.agentId} t${o.trial} is a harness error: ${o.grade.checks.find((c) => !c.passed)?.evidence ?? "no detail recorded"}`);
  if (kind === "run") return 0;
  return wrong.length === 0 && broken.length === 0 ? 0 : 1;
}

async function writeReport(db: Awaited<ReturnType<typeof connect>>, id: string, casesDir: string): Promise<string> {
  const results = await loadResults(db, id, loadCases(casesDir), agentsFile);
  if (results.kind !== "run") throw new Error(`batch ${id} is an ${results.kind} batch; only run batches are written to results`);
  return writeRun(results);
}

async function main(): Promise<number> {
  const [command, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);
  const casesDir = flags.values["cases-dir"] ?? defaultCasesDir;
  switch (command) {
    case "validate": {
      const { ok, errors } = validateAll(casesDir);
      for (const e of errors) console.error(e);
      console.log(`${ok.length} case(s) valid, ${errors.length} invalid`);
      return errors.length === 0 ? 0 : 1;
    }
    case "run":
    case "oracle":
    case "noop": {
      const kind = command as Kind;
      const cases = inSplit(loadCases(casesDir, flags.values.cases), flags.values.split);
      if (cases.length === 0) throw new Error("no cases match --cases and --split");
      const skill = flags.bools.has("skill");
      if (kind === "run") {
        if (!flags.values.agents) throw new Error("run needs --agents");
        if (!flags.values.label) throw new Error("run needs --label");
        if (!skill) assertNoGlobalBeerusSkill();
      }
      const agents = kind === "run" ? cliAgents(agentsFile, (flags.values.agents as string).split(",")) : [];
      const db = await connect();
      try {
        const { id, outcomes } = await runBatch(db, { kind, label: kind === "run" ? (flags.values.label as string) : kind, agents, cases, trials: Number(flags.values.trials ?? 1), skill, workers: workerCount(flags.values.workers) }, claudeJudge, console.log);
        console.log(`\nbatch ${id}`);
        if (kind === "run") console.log(await writeReport(db, id, casesDir));
        return summarise(kind, outcomes);
      } finally {
        await db.end();
      }
    }
    case "grade": {
      const id = flags.positional[0];
      if (!id) throw new Error("grade needs a batch id");
      const db = await connect();
      try {
        const grades = await regrade(db, id, loadCases(casesDir), claudeJudge, console.log);
        console.log(`${grades.filter((g) => g.pass).length}/${grades.length} passed`);
        return 0;
      } finally {
        await db.end();
      }
    }
    case "report": {
      const id = flags.positional[0];
      if (!id) throw new Error("report needs a batch id");
      const db = await connect();
      try {
        console.log(await writeReport(db, id, casesDir));
        return 0;
      } finally {
        await db.end();
      }
    }
    case "compare": {
      const [a, b] = flags.positional;
      if (!a || !b) throw new Error("compare needs two run folders or results.json paths");
      console.log(compare(loadResultsFile(a), loadResultsFile(b)));
      return 0;
    }
    case "trigger": {
      if (!flags.values.agents) throw new Error("trigger needs --agents");
      if (!flags.values.label) throw new Error("trigger needs --label");
      const runs = Number(flags.values.runs ?? 3);
      if (!Number.isInteger(runs) || runs < 1) throw new Error(`--runs must be a whole number of 1 or more, not ${flags.values.runs}`);
      const report = await runTriggers(cliAgents(agentsFile, flags.values.agents.split(",")), loadQueries(), runs, workerCount(flags.values.workers), console.log);
      const now = new Date().toISOString();
      const dir = path.join(resultsDir, folderName({ started_at: now, label: `trigger ${flags.values.label}` }));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "trigger.json"), JSON.stringify(report, null, 2) + "\n");
      console.log(`\n${triggerText(report)}\n${dir}`);
      return 0;
    }
    default:
      console.error(usage);
      return 2;
  }
}

main().then(
  (code) => process.exit(code),
  (err: Error) => {
    console.error(`bench: ${err.message}`);
    process.exit(1);
  },
);
