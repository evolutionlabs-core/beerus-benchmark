<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/evolutionlabs-core/beerus/main/web/brand/mark-dark.svg">
    <img src="https://raw.githubusercontent.com/evolutionlabs-core/beerus/main/web/brand/mark-light.svg" alt="Beerus" width="88">
  </picture>
</p>

# Beerus Benchmark

Beerus Benchmark measures how well AI coding agents use [Beerus](https://github.com/evolutionlabs-core/beerus). It gives agents 25 real banking tasks, runs each one against a live Beerus, and grades the result from the banks' own state, the commands the agent ran and its final answer.

Use it to compare agents, and to check that [Beerus Skills](https://github.com/evolutionlabs-core/beerus-skills) makes them better.

## Results

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/results-dark.svg">
    <img src="docs/results-light.svg" alt="With the Beerus skill, Claude Haiku passed 23 of 25 tasks, up from 15, and Claude Sonnet 23, up from 11" width="760">
  </picture>
</p>

Each agent ran each task once through Claude Code, first without the skill and then with it.

## Requirements

- Node.js 24
- Postgres
- [Beerus](https://github.com/evolutionlabs-core/beerus#install) on your `PATH`
- The agents you want to test, such as Claude Code, OpenCode or Codex
- On Linux, `bubblewrap` to sandbox each agent. macOS uses its built-in sandbox.

```bash
sudo apt install bubblewrap
```

`connect.localhost`, `bank-a.localhost` and `bank-b.localhost` must point to 127.0.0.1. macOS does this already. On Linux without systemd-resolved, add them to `/etc/hosts`:

```bash
echo "127.0.0.1 connect.localhost bank-a.localhost bank-b.localhost" | sudo tee -a /etc/hosts
```

If Postgres needs a user or password, set:

```bash
export AGENTBENCH_DATABASE_URL=postgres://USER:PASSWORD@localhost/agentbench
export AGENTBENCH_ADMIN_URL=postgres://USER:PASSWORD@localhost/postgres
```

## Install

```bash
git clone https://github.com/evolutionlabs-core/beerus-benchmark
cd beerus-benchmark
npm install
npm run bench -- validate
```

`validate` checks every case before you spend time on a run.

## Run

Run Claude Haiku on every case:

```bash
npm run bench -- run --agents claude-haiku --label baseline
```

Each run writes a report to `results/`, with the pass rate, time and tokens per agent and a ✓ or ✗ for every case. Agents are set in [agents.yml](agents.yml).

## Test a skill

Run the held-out cases without the skill, then with it, and compare the two:

```bash
npm run bench -- run --agents claude-haiku --label without --split holdout
npm run bench -- run --agents claude-haiku --label with --split holdout --skill
npm run bench -- compare results/RUN_WITHOUT results/RUN_WITH
```

`--skill` uses the skill in `AGENTBENCH_SKILL_DIR`. Point it at your copy of Beerus Skills:

```bash
export AGENTBENCH_SKILL_DIR=~/beerus-skills/skills/beerus
```

Check that the skill's description makes agents load it when they should, and only then:

```bash
npm run bench -- trigger --agents claude-haiku --label description
```

## What you can do

| I want to | Command |
|---|---|
| Score one or more agents | `run --agents A,B --label NAME` |
| Run only some cases | `run --cases 001-010` or `--split train` |
| Repeat each case | `run --trials 3` |
| Run faster | `run --workers 8` (1 to 20, default 4; fewer if Postgres has no room, and it says so) |
| Measure what a skill adds | `compare RUN_A RUN_B` |
| Test a skill's description | `trigger --agents A --label NAME` |
| Check the grader | `oracle` must pass every case, `noop` must fail every case |
| Grade a run again | `grade BATCH_ID` |

## Documentation

- [CASES.md](CASES.md): every task, what passes and why it exists
- [SPEC.md](SPEC.md): how runs are sandboxed, graded and reported
