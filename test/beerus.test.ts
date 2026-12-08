import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Beerus } from "../harness/beerus.js";

let dir = "";
let oldPath = "";

beforeAll(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bench-beerus-")));
  fs.mkdirSync(path.join(dir, "bin"));
  fs.writeFileSync(
    path.join(dir, "bin", "beerus"),
    '#!/bin/sh\nn=$(cat count 2>/dev/null || echo 0); n=$((n+1)); echo $n > count\nif [ "$1" = repair ] && [ $n -le 2 ]; then echo "beerus: Bank B is repairing, so it cannot do this now." >&2; exit 1; fi\nif [ "$1" = broken ]; then echo "beerus: no such bank" >&2; exit 1; fi\necho "done $n"\n',
    { mode: 0o755 },
  );
  oldPath = process.env.PATH ?? "";
  process.env.PATH = `${path.join(dir, "bin")}:${oldPath}`;
});

afterAll(() => {
  process.env.PATH = oldPath;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("harness beerus calls", () => {
  it("retry while a bank is repairing and fail at once on other errors", async () => {
    const b = new Beerus(dir);
    expect((await b.ok(["repair"])).stdout).toBe("done 3\n");
    fs.rmSync(path.join(dir, "count"));
    await expect(b.ok(["broken"])).rejects.toThrow("beerus broken exited 1: beerus: no such bank");
    expect(fs.readFileSync(path.join(dir, "count"), "utf8").trim()).toBe("1");
  });
});
