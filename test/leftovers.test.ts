import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { benchTmp } from "../harness/paths.js";
import { alive } from "../harness/proc.js";
import { beerusIn, stopLeftovers, stopProcesses, within } from "../harness/stack.js";

let inside = "";
let outside = "";
const children: ChildProcess[] = [];

function start(name: string, cwd: string): ChildProcess {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 300000)", ...name.split(" ")], { cwd, stdio: "ignore" });
  children.push(child);
  return child;
}

async function listed(dir: string, pid: number | undefined): Promise<boolean> {
  for (let i = 0; i < 50; i++) {
    if ((await beerusIn(dir)).includes(pid as number)) return true;
    await new Promise((r) => setImmediate(r));
  }
  return false;
}

beforeAll(() => {
  fs.mkdirSync(benchTmp, { recursive: true });
  inside = fs.mkdtempSync(path.join(benchTmp, "leftover-"));
  outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "outside-")));
});

afterAll(() => {
  for (const c of children) c.kill("SIGKILL");
  fs.rmSync(inside, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

describe("paths", () => {
  it.each([
    { dir: "/a/b", p: "/a/b", want: true },
    { dir: "/a/b", p: "/a/b/c/d", want: true },
    { dir: "/a/b", p: "/a/bc", want: false },
    { dir: "/a/b", p: "/a", want: false },
  ])("$p within $dir", ({ dir, p, want }) => {
    expect(within(dir, p)).toBe(want);
  });
});

describe("beerus processes left behind", () => {
  it("finds one by its folder, stops it though it leads no group, and leaves others alone", async () => {
    const sub = path.join(inside, "ws", "bin");
    fs.mkdirSync(sub, { recursive: true });
    const mine = start("beerus up", sub);
    const elsewhere = start("beerus up", outside);
    const unrelated = start("sleeper", inside);
    expect(await listed(path.join(inside, "ws"), mine.pid)).toBe(true);
    const found = await beerusIn(benchTmp);
    expect(found).toContain(mine.pid);
    expect(found).not.toContain(elsewhere.pid);
    expect(found).not.toContain(unrelated.pid);
    await stopProcesses([mine.pid as number], 2000);
    expect(alive(mine.pid as number)).toBe(false);
    expect(alive(elsewhere.pid as number)).toBe(true);
    expect(alive(unrelated.pid as number)).toBe(true);
  });

  it("says what it stops at the start of a batch", async () => {
    const left = start("beerus up", inside);
    expect(await listed(inside, left.pid)).toBe(true);
    const lines: string[] = [];
    await stopLeftovers((l) => lines.push(l));
    expect(alive(left.pid as number)).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(new RegExp(`^stopping \\d+ beerus processe?s? left in ${benchTmp} by an earlier batch: .*\\b${left.pid}\\b`));
  });
});
