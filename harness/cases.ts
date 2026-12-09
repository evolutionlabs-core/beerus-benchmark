import fs from "node:fs";
import path from "node:path";
import { parse, type ScalarTag } from "yaml";
import type { ZodError, ZodTypeAny, z } from "zod";
import { declaresRef, refTokens } from "./refs.js";
import { fixtureSchema, goldSchema, inputSchema, type Fixture, type Gold, type Input } from "./schema.js";

const leadingZero: ScalarTag = { tag: "tag:yaml.org,2002:str", default: true, test: /^0[0-9]+$/, resolve: (text: string) => text };

export function parseYaml(text: string): unknown {
  return parse(text, { customTags: (tags) => [leadingZero, ...(tags as ScalarTag[])] });
}

export type Case = { id: string; dir: string; input: Input; fixture: Fixture; gold: Gold };

export class CaseError extends Error {}

function formatIssues(file: string, error: ZodError): string {
  return error.issues.map((i) => `${file}: ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
}

function readYaml<S extends ZodTypeAny>(file: string, schema: S): z.infer<S> {
  let raw: unknown;
  try {
    raw = parseYaml(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new CaseError(`${file}: ${(err as Error).message}`);
  }
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) throw new CaseError(formatIssues(file, parsed.error));
  return parsed.data;
}

export function declaredRefs(fixture: Fixture): Set<string> {
  const out = new Set<string>();
  for (const b of fixture.banks) if (b.ref) out.add(b.ref);
  for (const c of fixture.customers) {
    out.add(c.ref);
    for (const a of c.accounts) out.add(a.ref);
  }
  for (const b of fixture.businesses) out.add(b.ref);
  return out;
}

function checkRefs(c: Case): string[] {
  const declared = declaredRefs(c.fixture);
  const problems: string[] = [];
  const scan = (where: string, text: string) => {
    for (const token of refTokens(text)) {
      if (!declaresRef(declared, token)) problems.push(`${c.id}: ${where}: @${token} is not declared in fixture.yml`);
    }
  };
  c.input.turns.forEach((t, i) => scan(`turns.${i}.say`, t.say));
  c.fixture.transfers.forEach((t, i) => {
    scan(`transfers.${i}.from`, `@${t.from}`);
    if (t.to) scan(`transfers.${i}.to`, `@${t.to}`);
  });
  c.gold.actions.forEach((a, i) => scan(`actions.${i}.run`, a.run ?? ""));
  c.gold.files.forEach((f, i) => scan(`files.${i}.content`, f.content));
  scan("answer", c.gold.answer);
  scan("expect", JSON.stringify(c.gold.expect));
  scan("must_not", JSON.stringify(c.gold.must_not));
  scan("tests", JSON.stringify(c.gold.tests));
  return problems;
}

export function loadCase(dir: string): Case {
  const input = readYaml(path.join(dir, "input.yml"), inputSchema);
  const fixture = readYaml(path.join(dir, "fixture.yml"), fixtureSchema);
  const gold = readYaml(path.join(dir, "gold.yml"), goldSchema);
  if (path.basename(dir) !== input.id) throw new CaseError(`${dir}: folder name must equal the case id ${input.id}`);
  const c: Case = { id: input.id, dir, input, fixture, gold };
  const problems = checkRefs(c);
  if (problems.length > 0) throw new CaseError(problems.join("\n"));
  return c;
}

export function caseDirs(root: string): string[] {
  if (!fs.existsSync(root)) throw new CaseError(`${root}: no such cases folder`);
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^\d{3}$/.test(e.name))
    .map((e) => path.join(root, e.name))
    .sort();
}

export function selectIds(spec: string | undefined, all: string[]): string[] {
  if (spec === undefined || spec === "all") return all;
  const wanted = new Set<string>();
  for (const part of spec.split(",")) {
    const range = /^(\d{3})-(\d{3})$/.exec(part);
    if (range) {
      const [lo, hi] = [Number(range[1]), Number(range[2])];
      for (const id of all) if (Number(id) >= lo && Number(id) <= hi) wanted.add(id);
      continue;
    }
    if (!/^\d{3}$/.test(part)) throw new CaseError(`bad case selector ${part}; use 015, 001-030 or a comma list`);
    if (!all.includes(part)) throw new CaseError(`no case ${part}`);
    wanted.add(part);
  }
  return all.filter((id) => wanted.has(id));
}

export function loadCases(root: string, spec?: string): Case[] {
  const dirs = caseDirs(root);
  const ids = selectIds(spec, dirs.map((d) => path.basename(d)));
  return ids.map((id) => loadCase(path.join(root, id)));
}

export function inSplit(cases: Case[], split: string | undefined): Case[] {
  if (split === undefined) return cases;
  if (split !== "train" && split !== "holdout") throw new CaseError(`--split must be train or holdout, not ${split}`);
  return cases.filter((c) => c.input.split === split);
}

export function validateAll(root: string): { ok: string[]; errors: string[] } {
  const ok: string[] = [];
  const errors: string[] = [];
  for (const dir of caseDirs(root)) {
    try {
      loadCase(dir);
      ok.push(path.basename(dir));
    } catch (err) {
      errors.push((err as Error).message);
    }
  }
  return { ok, errors };
}
