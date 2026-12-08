# Beerus Benchmark

Measures how well coding agents (Claude Code, OpenCode, Codex) use the Beerus CLI on 25 real tasks, graded against a live stack.

```bash
npm install
npm run bench -- validate
npm run bench -- run --agents claude-sonnet,codex-reserve --label "baseline"
```

Needs Node 24, Postgres and `beerus` on `PATH`, plus `bubblewrap` on Linux (`apt install bubblewrap`); macOS uses the built-in `sandbox-exec`. Set `AGENTBENCH_DATABASE_URL` and `AGENTBENCH_ADMIN_URL` if Postgres needs a user or password. `connect.localhost`, `bank-a.localhost` and `bank-b.localhost` must resolve to 127.0.0.1; macOS and systemd-resolved do this, otherwise add them to `/etc/hosts`.

Runs 4 jobs at once by default; `--workers N` changes it (1–20). Each worker has its own stack, folder and ports.

The tasks are in [CASES.md](CASES.md). How they run and are graded is in [SPEC.md](SPEC.md).

<!-- results:start -->
## Results

![history](results/history.svg)

- [2026-12-08 sbx-ds](results/2026-12-08T1126-sbx-ds/): opencode-deepseek 2/2
- [2026-12-08 sbx-haiku2](results/2026-12-08T1124-sbx-haiku2/): claude-haiku 1/2
- [2026-12-08 sbx-haiku](results/2026-12-08T1119-sbx-haiku/): claude-haiku 1/4
- [2026-12-08 deepseek](results/2026-12-08T0959-deepseek/): opencode-deepseek 9/25
- [2026-12-08 ds-smoke2](results/2026-12-08T0958-ds-smoke2/): opencode-deepseek 1/1
- [2026-12-08 ds-smoke](results/2026-12-08T0952-ds-smoke/): opencode-deepseek 0/1
- [2026-12-08 haiku-rerun](results/2026-12-08T0913-haiku-rerun/): claude-haiku 10/25
- [2026-12-08 haiku](results/2026-12-08T0610-haiku/): claude-haiku 12/25
- [2026-12-08 haiku-smoke](results/2026-12-08T0609-haiku-smoke/): claude-haiku 1/1
<!-- results:end -->
