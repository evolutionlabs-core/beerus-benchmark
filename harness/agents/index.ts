import fs from "node:fs";
import { parse } from "yaml";
import { z } from "zod";
import { CliAgent } from "./cli.js";
import type { AgentSpec } from "./types.js";

const specSchema = z
  .object({
    id: z.string(),
    cli: z.enum(["claude", "opencode", "codex"]),
    model: z.string(),
    run: z.array(z.string()).min(1),
    resume: z.array(z.string()).min(1),
  })
  .strict()
  .refine((s) => ![...s.run, ...s.resume].includes("--disable-slash-commands"), { message: "--disable-slash-commands also disables skills; remove it" });

export function loadAgentSpecs(file: string): AgentSpec[] {
  const parsed = z.array(specSchema).safeParse(parse(fs.readFileSync(file, "utf8")));
  if (!parsed.success) throw new Error(`${file}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  return parsed.data;
}

export function cliAgents(file: string, ids: string[]): CliAgent[] {
  const specs = loadAgentSpecs(file);
  return ids.map((id) => {
    const spec = specs.find((s) => s.id === id);
    if (!spec) throw new Error(`no agent ${id} in ${file}; known: ${specs.map((s) => s.id).join(", ")}`);
    return new CliAgent(spec);
  });
}
