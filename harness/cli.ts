import { claudeJudge } from "../grader/answer.js";
import { cliAgents } from "./agents/index.js";
import { runBatch, type Kind, type Outcome } from "./batch.js";
import { loadCases, validateAll } from "./cases.js";
import { connect } from "./db.js";
import { exportBatch } from "./export.js";
import { agentsFile, defaultCasesDir } from "./paths.js";
import { regrade } from "./regrade.js";
import { loadReport, writeReport } from "./report.js";
import { assertNoGlobalBeerusSkill } from "./runner.js";

type Flags = { positional: string[]; values: Record<string, string>; bools: Set<string> };

const valueFlags = new Set(["agents", "cases", "trials", "cases-dir"]);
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
  run --agents A,B [--cases 001-030] [--trials N] [--skill] [--cases-dir DIR]
  oracle [--cases ...] [--cases-dir DIR]
  noop [--cases ...] [--cases-dir DIR]
  grade BATCH_ID [--cases-dir DIR]
  report BATCH_ID
  export BATCH_ID`;

function summarise(kind: Kind, outcomes: Outcome[]): number {
  const wrong = outcomes.filter((o) => (kind === "noop" ? o.grade.pass : !o.grade.pass));
  const word = kind === "noop" ? "passed but must fail" : "failed";
  console.log(`\n${outcomes.length} run(s), ${wrong.length} ${kind === "run" ? "failed" : word}`);
  for (const o of wrong) console.log(`  ${o.caseId} ${o.agentId} t${o.trial}`);
  return kind === "run" ? 0 : wrong.length === 0 ? 0 : 1;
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
      const cases = loadCases(casesDir, flags.values.cases);
      const skill = flags.bools.has("skill");
      if (kind === "run") {
        if (!flags.values.agents) throw new Error("run needs --agents");
        if (!skill) assertNoGlobalBeerusSkill();
      }
      const agents = kind === "run" ? cliAgents(agentsFile, (flags.values.agents as string).split(",")) : [];
      const db = await connect();
      try {
        const { id, outcomes } = await runBatch(db, { kind, agents, cases, trials: Number(flags.values.trials ?? 1), skill }, claudeJudge, console.log);
        console.log(`\nbatch ${id}`);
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
        const files = writeReport(await loadReport(db, id));
        console.log(`${files.json}\n${files.md}`);
        return 0;
      } finally {
        await db.end();
      }
    }
    case "export": {
      const id = flags.positional[0];
      if (!id) throw new Error("export needs a batch id");
      const db = await connect();
      try {
        console.log(await exportBatch(db, id));
        return 0;
      } finally {
        await db.end();
      }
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
