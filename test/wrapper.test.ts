import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installWrapper, renderWrapper } from "../harness/wrapper.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

let dir = "";
let fake = "";
let calls = "";
let pids = "";
let wrapper = "";
const initFlags = ["--control-port", "18470", "--nibss-port", "18471"];

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-wrapper-"));
  fake = path.join(dir, "real-beerus");
  calls = path.join(dir, "calls.jsonl");
  pids = path.join(dir, "pids.jsonl");
  fs.writeFileSync(fake, '#!/bin/sh\necho "out: $*"\necho "err: $*" 1>&2\nexit ${FAKE_EXIT:-0}\n', { mode: 0o755 });
});

function install(real: string): void {
  wrapper = path.join(dir, "beerus-wrapper");
  fs.writeFileSync(wrapper, renderWrapper({ realBinary: real, callsFile: calls, pidsFile: pids, initFlags }), { mode: 0o755 });
}

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function call(args: string[], extraEnv: Record<string, string> = {}, real = fake) {
  fs.rmSync(calls, { force: true });
  install(real);
  const res = spawnSync("node", [wrapper, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, ...extraEnv } });
  const all = fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const logged = all.filter((r) => r.exit_code !== null);
  return { res, logged };
}

describe("beerus wrapper", () => {
  it("runs as plain CommonJS under any node", () => {
    const bin = path.join(dir, "installed", "bin");
    const target = installWrapper(bin, { realBinary: fake, callsFile: calls, pidsFile: pids });
    expect(JSON.parse(fs.readFileSync(path.join(bin, "package.json"), "utf8"))).toEqual({ type: "commonjs" });
    const res = spawnSync("node", ["--no-experimental-detect-module", target, "get", "banks"], { cwd: dir, encoding: "utf8" });
    expect([res.status, res.stdout]).toEqual([0, "out: get banks\n"]);
  });

  it("passes output and exit code through and logs the call", () => {
    const { res, logged } = call(["transfer", "--amount", "5"], { FAKE_EXIT: "3" });
    expect([res.status, res.stdout, res.stderr]).toEqual([3, "out: transfer --amount 5\n", "err: transfer --amount 5\n"]);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ argv: ["transfer", "--amount", "5"], cwd: fs.realpathSync(dir), exit_code: 3, stdout: "out: transfer --amount 5\n", stderr: "err: transfer --amount 5\n" });
    expect(typeof logged[0].duration_ms).toBe("number");
  });

  it("writes a start record before the final one", () => {
    call(["get", "banks"]);
    const lines = fs.readFileSync(calls, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ argv: ["get", "banks"], exit_code: null, started: true });
    expect(lines[1]).toMatchObject({ id: lines[0].id, exit_code: 0 });
  });

  it("replaces every port flag on init with the bench flags and logs both", () => {
    const plain = call(["init"]);
    expect(plain.res.stdout).toBe("out: init --control-port 18470 --nibss-port 18471\n");
    expect(plain.logged[0]).toMatchObject({ argv: ["init"], sent_argv: ["init", ...initFlags], injected: initFlags });
    const own = call(["init", "--control-port=19000", "--nibss-port", "80"]);
    expect(own.res.stdout).toBe("out: init --control-port 18470 --nibss-port 18471\n");
    expect(own.logged[0]).toMatchObject({ argv: ["init", "--control-port=19000", "--nibss-port", "80"], sent_argv: ["init", ...initFlags] });
    const other = call(["get", "banks"]);
    expect(other.res.stdout).toBe("out: get banks\n");
  });

  it("starts up detached, records its pid and returns once it is ready", () => {
    const upFake = path.join(dir, "up-beerus");
    fs.writeFileSync(upFake, '#!/bin/sh\necho "Beerus is running."\necho "Press Ctrl+C to stop."\nsleep 30\n', { mode: 0o755 });
    fs.rmSync(pids, { force: true });
    const started = Date.now();
    const { res, logged } = call(["up"], {}, upFake);
    expect(Date.now() - started).toBeLessThan(10000);
    expect([res.status, res.stdout]).toEqual([0, "Beerus is running.\nPress Ctrl+C to stop.\n"]);
    const pid = (JSON.parse(fs.readFileSync(pids, "utf8").trim()) as { pid: number }).pid;
    expect(logged[0]).toMatchObject({ argv: ["up"], exit_code: 0, detached_pid: pid });
    process.kill(-pid, "SIGKILL");
  });
});
