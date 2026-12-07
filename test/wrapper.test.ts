import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const wrapper = path.join(import.meta.dirname, "..", "harness", "bin", "beerus");
let dir = "";
let fake = "";
let calls = "";

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-wrapper-"));
  fake = path.join(dir, "real-beerus");
  calls = path.join(dir, "calls.jsonl");
  fs.writeFileSync(fake, '#!/bin/sh\necho "out: $*"\necho "err: $*" 1>&2\nexit ${FAKE_EXIT:-0}\n', { mode: 0o755 });
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function call(args: string[], extraEnv: Record<string, string> = {}) {
  fs.rmSync(calls, { force: true });
  const res = spawnSync("node", [wrapper, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, AGENTBENCH_REAL_BEERUS: fake, AGENTBENCH_CALLS: calls, ...extraEnv } });
  const logged = fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { res, logged };
}

describe("beerus wrapper", () => {
  it("passes output and exit code through and logs the call", () => {
    const { res, logged } = call(["transfer", "--amount", "5"], { FAKE_EXIT: "3" });
    expect([res.status, res.stdout, res.stderr]).toEqual([3, "out: transfer --amount 5\n", "err: transfer --amount 5\n"]);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ argv: ["transfer", "--amount", "5"], cwd: fs.realpathSync(dir), exit_code: 3, stdout: "out: transfer --amount 5\n", stderr: "err: transfer --amount 5\n" });
    expect(typeof logged[0].duration_ms).toBe("number");
  });

  it("adds the stack ports to init only when the agent left them out", () => {
    const flags = JSON.stringify(["--control-port", "18470", "--nibss-port", "18471"]);
    const plain = call(["init"], { AGENTBENCH_INIT_FLAGS: flags });
    expect(plain.res.stdout).toBe("out: init --control-port 18470 --nibss-port 18471\n");
    expect(plain.logged[0]).toMatchObject({ argv: ["init"], injected: ["--control-port", "18470", "--nibss-port", "18471"] });
    const own = call(["init", "--control-port=19000"], { AGENTBENCH_INIT_FLAGS: flags });
    expect(own.res.stdout).toBe("out: init --control-port=19000 --nibss-port 18471\n");
    const other = call(["get", "banks"], { AGENTBENCH_INIT_FLAGS: flags });
    expect(other.res.stdout).toBe("out: get banks\n");
  });

  it("starts up detached, records its pid and returns once it is ready", () => {
    const upFake = path.join(dir, "up-beerus");
    fs.writeFileSync(upFake, '#!/bin/sh\necho "Beerus is running."\necho "Press Ctrl+C to stop."\nsleep 30\n', { mode: 0o755 });
    const pids = path.join(dir, "pids.jsonl");
    fs.rmSync(pids, { force: true });
    const started = Date.now();
    const { res, logged } = call(["up"], { AGENTBENCH_REAL_BEERUS: upFake, AGENTBENCH_PIDS: pids });
    expect(Date.now() - started).toBeLessThan(10000);
    expect([res.status, res.stdout]).toEqual([0, "Beerus is running.\nPress Ctrl+C to stop.\n"]);
    const pid = (JSON.parse(fs.readFileSync(pids, "utf8").trim()) as { pid: number }).pid;
    expect(logged[0]).toMatchObject({ argv: ["up"], exit_code: 0, detached_pid: pid });
    process.kill(-pid, "SIGKILL");
  });
});
