# Beerus Benchmark

Measures how well coding agents (Claude Code, OpenCode, Codex) use the Beerus CLI on 25 real tasks, graded against a live stack.

## Requirements

- Node 24, Postgres, and `beerus` on `PATH`
- Linux: `bubblewrap` (`apt install bubblewrap`). macOS uses the built-in `sandbox-exec`.
- `connect.localhost`, `bank-a.localhost` and `bank-b.localhost` resolve to 127.0.0.1. macOS and systemd-resolved do this; otherwise add them to `/etc/hosts`.
- `AGENTBENCH_DATABASE_URL` and `AGENTBENCH_ADMIN_URL` if Postgres needs a user or password.
- `AGENTBENCH_SKILL_DIR` to test a skill outside `skills/beerus`.

## Run

```bash
npm install
npm run bench -- validate
npm run bench -- run --agents claude-sonnet,codex-reserve --label baseline
npm run bench -- run --agents claude-sonnet --label with-skill --skill
npm run bench -- compare results/RUN_A results/RUN_B
npm run bench -- trigger --agents claude-sonnet --label description
```

- `run` writes a folder under [results/](results/). `--split train|holdout` picks a case set; `--workers N` (1–20, default 4) sets how many run at once.
- `compare` shows what the skill adds: pass rate, time and tokens, with and without.
- `trigger` checks that the skill's description makes the agent load it.

## More

- [CASES.md](CASES.md): the tasks.
- [SPEC.md](SPEC.md): how they run and are graded.
