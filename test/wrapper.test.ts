import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Launcher } from "../harness/launcher.js";
import { alive, run, waitFor } from "../harness/proc.js";
import { installWrapper } from "../harness/wrapper.js";

let dir = "";
let calls = "";
let pids = "";
let wrapper = "";
let launcher: Launcher;
const initFlags = ["--control-port", "18470", "--nibss-port", "18471"];

beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bench-wrapper-")));
  const fake = path.join(dir, "real-beerus");
  calls = path.join(dir, "calls.jsonl");
  pids = path.join(dir, "pids.jsonl");
  fs.writeFileSync(
    fake,
    '#!/bin/sh\nif [ "$1" = up ]; then echo "Press Ctrl+C to stop."; echo $$ > "$UP_PID"; exec sleep 300; fi\nif [ "$1" = read ]; then cat; exit 0; fi\necho "out: $*"\necho "err: $*" 1>&2\nexit ${FAKE_EXIT:-0}\n',
    { mode: 0o755 },
  );
  const socket = path.join(dir, "l.sock");
  launcher = await Launcher.start({ socket, realBinary: fake, callsFile: calls, pidsFile: pids, initFlags });
  wrapper = installWrapper(path.join(dir, "bin"), { socket });
});

afterAll(async () => {
  await launcher.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function logged(): Record<string, unknown>[] {
  return fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
}

async function call(args: string[], extraEnv: Record<string, string> = {}, input?: string) {
  fs.rmSync(calls, { force: true });
  const res = await run("node", ["--no-experimental-detect-module", wrapper, ...args], { cwd: dir, input, env: { ...process.env, ...extraEnv }, timeoutMs: 10000 });
  return { res: { status: res.code, stdout: res.stdout, stderr: res.stderr }, lines: logged() };
}

describe("beerus wrapper and launcher", () => {
  it("passes output, exit code and the agent's env through, and logs a start and a final record", async () => {
    const { res, lines } = await call(["transfer", "--amount", "5"], { FAKE_EXIT: "3" });
    expect(JSON.parse(fs.readFileSync(path.join(dir, "bin", "package.json"), "utf8"))).toEqual({ type: "commonjs" });
    expect([res.status, res.stdout, res.stderr]).toEqual([3, "out: transfer --amount 5\n", "err: transfer --amount 5\n"]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ argv: ["transfer", "--amount", "5"], exit_code: null, started: true });
    expect(lines[1]).toMatchObject({ id: lines[0]?.id, argv: ["transfer", "--amount", "5"], cwd: dir, exit_code: 3, stdout: "out: transfer --amount 5\n", stderr: "err: transfer --amount 5\n" });
  });

  it("forwards piped stdin", async () => {
    expect((await call(["read"], {}, "apiVersion: v1\n")).res.stdout).toBe("apiVersion: v1\n");
  });

  it("replaces every port flag on init with the bench flags and logs both", async () => {
    const plain = await call(["init"]);
    expect(plain.res.stdout).toBe("out: init --control-port 18470 --nibss-port 18471\n");
    expect(plain.lines[1]).toMatchObject({ argv: ["init"], sent_argv: ["init", ...initFlags], injected: initFlags });
    const own = await call(["init", "--control-port=19000", "--nibss-port", "80"]);
    expect(own.res.stdout).toBe("out: init --control-port 18470 --nibss-port 18471\n");
    expect((await call(["init", "--help"])).res.stdout).toBe("out: init --help\n");
  });

  it("keeps up attached: it runs until the caller dies, then stops", async () => {
    const upPid = path.join(dir, "up.pid");
    fs.rmSync(calls, { force: true });
    const child = spawn("node", [wrapper, "up"], { cwd: dir, env: { ...process.env, UP_PID: upPid }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d.toString()));
    const pid = await waitFor("up to start", 10000, async () => (fs.existsSync(upPid) && fs.readFileSync(upPid, "utf8").trim() !== "" ? Number(fs.readFileSync(upPid, "utf8")) : undefined));
    await waitFor("the ready line", 5000, async () => out.includes("Press Ctrl+C to stop."));
    expect(alive(pid)).toBe(true);
    expect((JSON.parse(fs.readFileSync(pids, "utf8").trim().split("\n").pop() as string) as { pid: number }).pid).toBeGreaterThan(0);
    child.kill("SIGKILL");
    await waitFor("up to stop", 15000, async () => !alive(pid));
    await waitFor("the final record", 5000, async () => logged().some((l) => l.exit_code !== null));
    expect(logged().find((l) => l.exit_code !== null)).toMatchObject({ argv: ["up"] });
  });
});
