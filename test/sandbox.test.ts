import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { run } from "../harness/proc.js";
import { ancestors, installRoots, sandboxPrefix, seatbeltProfile, type SandboxSpec } from "../harness/sandbox.js";

let root = "";
let spec: SandboxSpec;

function hasBwrap(): boolean {
  try {
    execFileSync("which", ["bwrap"]);
    return true;
  } catch {
    return false;
  }
}

beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bench-sandbox-")));
  const home = path.join(root, "home");
  for (const d of ["home/.claude", "home/code", "repo", "ws", "bin"]) fs.mkdirSync(path.join(root, d), { recursive: true });
  fs.writeFileSync(path.join(home, "code", "secret.txt"), "private\n");
  fs.writeFileSync(path.join(home, ".claude", "auth.json"), "{}\n");
  fs.writeFileSync(path.join(root, "repo", "gold.yml"), "answer\n");
  fs.writeFileSync(path.join(root, "bin", "real-beerus"), "#!/bin/sh\necho real\n", { mode: 0o755 });
  spec = {
    home,
    hidden: [path.join(root, "repo")],
    visible: [path.join(root, "ws")],
    homeAllowed: [path.join(home, ".claude")],
    blockedBinaries: [path.join(root, "bin", "real-beerus")],
  };
});

afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe("agent sandbox", () => {
  it("finds install roots under home", () => {
    expect(installRoots("/h", ["/h/.nvm/versions/node/bin/node", "/usr/bin/node", "/h/.opencode/bin/opencode"])).toEqual(["/h/.nvm", "/h/.opencode"]);
  });

  it("writes a macOS profile that hides home, the repo and the real binary", () => {
    expect(seatbeltProfile(spec).split("\n")).toEqual([
      "(version 1)",
      "(allow default)",
      `(deny file-read* file-write* (subpath "${spec.home}"))`,
      `(allow file-read* file-write* (subpath "${spec.home}/.claude"))`,
      `(deny file-read* file-write* (subpath "${root}/repo"))`,
      `(allow file-read* file-write* (subpath "${root}/ws"))`,
      "(allow file-read-metadata)",
      ...ancestors(spec.visible).map((p) => `(allow file-read* (literal "${p}"))`),
      `(deny file-read* process-exec (literal "${root}/bin/real-beerus"))`,
    ]);
  });

  it.runIf(process.platform === "linux" && hasBwrap())("on Linux hides home, the repo and the real binary, and keeps the rest", async () => {
    const script = [
      `cat ${spec.home}/code/secret.txt || echo no-secret`,
      `cat ${spec.home}/.claude/auth.json`,
      `ls ${root}/repo | wc -l`,
      `${root}/bin/real-beerus || echo no-binary`,
      `echo ok > ${root}/ws/out && cat ${root}/ws/out`,
    ].join("; ");
    const [file, ...args] = [...sandboxPrefix(spec, "linux"), "sh", "-c", script];
    const res = await run(file as string, args, { timeoutMs: 20000 });
    expect(res.stdout.split("\n").filter(Boolean)).toEqual(["no-secret", "{}", "0", "no-binary", "ok"]);
  });
});
