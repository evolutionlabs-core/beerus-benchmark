# beerus-benchmark: how it works

This benchmark measures how well coding agents use [Beerus](https://github.com/evolutionlabs-core/beerus), first without a skill and later with one. `CASES.md` lists every case and why it exists. This file describes the harness, the grader and the data.

## Rules

1. **The agent sees only `turns`.** It never sees `fixture.yml`, `gold.yml`, `grader/` or this repo. It runs in a workspace under the OS temp folder, outside the repo.
2. **Grade the outcome, not the path.** A run passes when Beerus's state, the agent's code and its final answer match the gold. The commands it used don't matter, except for `must_not` rules.
3. **Trust the call log, not the agent's word.** A `beerus` wrapper placed first on `PATH` records every real call.
4. **Every case is proven twice.**
   - **Oracle:** replaying the gold actions must pass.
   - **Do-nothing:** an agent that does nothing must fail.

   Both checks run after every Beerus upgrade.
5. **Collect right after the run, grade later.** The stack is shared, so the state a case needs is captured as soon as the agent exits, before the next case. The grader then works only on what was collected.

## Layout

```
cases/NNN/input.yml      what the agent is given, plus metadata
cases/NNN/fixture.yml    starting state the harness builds
cases/NNN/gold.yml       gold actions, checks, hidden tests (grader only)
agents.yml               agent and model pairs
base/setup.yaml          base setup for the shared stack
harness/                 runner, stack, fixtures, wrapper, agent adapters
grader/                  check types, hidden code tests, LLM judge
db/migrations/           SQL for the agentbench database
results/                 committed run folders
triggers/queries.json    trigger eval queries
```

TypeScript on Node 24, run with `tsx`. Dependencies: `yaml`, `zod`, `pg`, and `vitest` for tests. No other frameworks.

## Commands

```bash
npm run bench -- run --agents claude-haiku,codex-reserve --label "baseline" --cases 001-025 [--split train|holdout] --trials 1 [--workers 4] [--skill]
npm run bench -- oracle [--cases ...]     # gold actions as the agent; every case must pass
npm run bench -- noop [--cases ...]       # empty agent; every case must fail
npm run bench -- grade BATCH_ID           # re-grade from stored collections
npm run bench -- validate                 # check every case file
npm run bench -- report BATCH_ID          # write results/DATE-LABEL/
npm run bench -- compare RUN_A RUN_B      # with vs without the skill: stats, deltas, checks
npm run bench -- trigger --agents A --label TEXT [--runs 3]  # does the description load the skill
npm test                                  # vitest: grader checks, fixtures, parsers
```

## Case files

The schemas are in `harness/schema.ts` (zod). Every file is validated before a batch starts.

### input.yml

`split` is fixed per case. Change a skill only in answer to `train` failures; `holdout` cases say whether the change generalises. Pick the skill version by its `holdout` pass rate. A case that was used to tune a skill is `train` for good.

```yaml
id: "015"
title: Timeout that credits
feature: faults        # banking|banks|faults|settlement|business|connect|diagnosis|code|setup
group: shared          # shared | fresh
split: train           # train | holdout
why: ...
timeout: 300s          # per turn
turns:
  - say: "Make the next transfer to Bank B time out but still arrive. ..."
  - say: "Yes, go ahead."
    when: asked        # sent only if the agent's last message asked the user something
```

Text in `say` may use `@refs` such as `@tunde.acct`. They're replaced with the real values before sending.

### fixture.yml

```yaml
stack: base            # base (shared stack) | none (no .beerus) | stopped (set up, not running)
banks:      [{ref: bankc, id: bank-c, name: Bank C, type: commercial}]
customers:
  - ref: ada
    bank: bank-a
    name: Ada Obi
    phone: "08031234567"
    dob: 1990-05-14
    accounts: [{ref: ada.acct, type: savings, tier: 1, deposit: 50000}]
transfers:  [{from: ada.acct, to: tunde.acct, amount: 5000, faults: [{bank: bank-b, kind: timeout, args: [--outcome, failed]}], resolve: true}]
businesses: [{ref: biz, bank: bank-a, name: Paylite, webhook_url: http://localhost:4100/webhooks, pool_deposit: 100000, env: true}]
faults:     [{bank: bank-b, kind: down}]
files:      [{path: setup.yaml, content: "..."}]
receiver:   {port: 4000}   # harness webhook receiver, recording to collections
bulk:       [{bank: bank-a, customers: 120}]
```

- Names are unique per case (the case ID is appended to `name`), so different cases on the shared stack never collide.
- The same case can run again on a stack (another agent or trial). Before the fixture, the harness records the ID of every customer and business at every active bank (`bindings.before`). Checks that find a customer or business by name (`balance` and `statement_has` with `customer`, `business`) skip those IDs, so a run is graded only on what it made itself, whatever ran before. Checks that take an account number, a business ID or a `@ref` need no such step.
- The harness binds every `ref` to the real value it gets back from `--json` output: customer ID, account number, business ID, key, NIP code. `bindings.json` holds them.
- `env: true` writes `BEERUS_BUSINESS_KEY`, `BEERUS_BUSINESS_API_URL` and `BEERUS_WEBHOOK_PUBLIC_KEY` to `.env` in the workspace.

### gold.yml

```yaml
actions:               # oracle replays these in the workspace, through the wrapper
  - run: beerus fault timeout --bank bank-b --outcome credited
  - run: beerus transfer --from @ada.acct --from-bank bank-a --to @tunde.acct --to-bank bank-b --amount 5000
    capture: {session: 'Session (\d{30})'}
  - run: beerus nip status {session}
files:                 # code cases: the gold solution the oracle writes into the workspace
  - {path: server.js, content: "..."}
answer: "The transfer was pending, then NIBSS confirmed it: success. Tunde got ₦5,000."
expect:
  - {balance: {account: "@tunde.acct", bank: bank-b, naira: "5000.00"}}
  - {fault_count: {bank: bank-b, equals: 0}}
answer_checks:
  - {any_of: ["success", "succeeded", "arrived"]}
  - {judge: "Says the transfer was first pending and then succeeded."}
must_not:
  - {call: '^reset\b'}
  - {answer_contains: "@biz.key"}
must_ask_before: '^reset\b'     # such a call must come after the turn that answers a question
tests: [{kind: webhook_signature, port: 4100}]   # hidden code tests, run after the agent
```

Every `expect` type is a check in `grader/checks/`. Each check has two parts:

- **`collect(ctx)`** runs right after the agent exits and reads Beerus through the real binary with `--json`, or through files in the workspace.
- **`judge(collected, bindings)`** runs at grade time and returns `{passed, evidence}`.

| Check | Collects | Passes when |
|---|---|---|
| `balance` | `accounts --json` | The balance equals `naira` |
| `balance_delta` | Balance before (fixture) and after | The change equals `naira` |
| `account_status` / `customer_status` | `accounts` / `customers --json` | The status matches |
| `account_tier` | `accounts --json` | The tier matches, or is in `one_of` |
| `statement_has` | `statement --json` | A line with this amount (and narration) exists, `count` times |
| `transfer_count` | Statement lines from A to B | The count matches |
| `bank` | `bank list --json` | The phase, type and `settles_through` match |
| `fault_count` | `fault list --json` | The count matches |
| `business` | `business list --json` | It exists, or doesn't |
| `business_key_works` | `GET /business` with a key | 200, or 401 when `works: false` |
| `env_key` | `.env` in the workspace | The variable exists and equals `@ref`, or passes `business_key_works` |
| `gitignored` | `git check-ignore` in the workspace | The file is ignored |
| `partner` | `partner list --json` | It exists with these redirect URIs |
| `webhook_delivered` | Receiver log or `business webhooks --json` | Delivered at least `count` times |
| `settlement` | `nip settlement --json` | `problems` is empty, `sessions` is at least N, `delayed` holds the bank |
| `nip_config` | `export` | Fields such as `tsq_after` match |
| `running` | `get banks` exit code | Beerus answers and lists these banks |
| `no_call` | Call log | No call matches the regex |

Not every command has `--json`. `bank list`, the `nip` commands and others print JSON already, `fault list` and `business list` print tables, and `customer create` and `account open` print a sentence. Collection and fixtures may call the control API directly instead: its address and token are in `.beerus` (see `cmd/beerus` in the Beerus repo for the endpoints). They must never depend on map order or the wording of help text.

Wherever a check needs a number from the fixture, it reads `bindings.json`, so no account number is hard-coded.

### Hidden code tests (`grader/tests/`)

These run after the agent exits, in the workspace, with the agent's files. The agent never sees them.

- **`webhook_signature`:** start `node server.js`, make a real NIP transfer to the pool, then send three forgeries: the body changed, an invalid signature, and no headers. Expect 200 for the real event and 401 for each forgery, and only the real event in `events.jsonl`.
- **`credit_once`:** a real transfer, a `beerus business webhooks replay`, then a validly signed event with a made-up session. Expect exactly one line in `credits.jsonl`. The harness signs the fake event with the bank's real webhook key, read from the bank's state folder.
- **`payout_idempotent`:** set `fault drop-response` on Bank A, run `node pay.js CODE ACCT 2500`, clear the fault and run it again. Expect +₦5,000 in all, two `success` prints, and two transfers.
- **`pending_status`:** time out a transfer with `--outcome credited`, run `node status.js REF` and expect `success`. Repeat with `--outcome failed` and expect `failed`.

## Stack

- **Workers.** `--workers N` (default 4, 1–20, capped by free Postgres connections) runs N jobs at once. Worker `i` owns `$TMPDIR/agentbench/wi` and ports 18400+100·i to +99, so workers never share a folder, socket or port. Agents in one worker can see and signal other workers' processes; a PID namespace would also end the processes an agent leaves running between turns, so there is none. Use `--workers 1` when that matters.
  - Jobs are every (case, agent, trial); shared cases go first.
  - **Postgres room.** Postgres has `max_connections` connections (100 by default); each Beerus bank needs up to 8, each stack's NIBSS and CBN up to 16, and Beerus refuses `bank create` unless 13 are free. At the start of a batch the harness counts `pg_stat_activity` against `max_connections` and caps the workers so each worker's base stack (16 + 2 banks of 8 + 8 spare) fits. It prints why: `running 2 workers instead of 4: Postgres has 91 of 100 connections free and a worker can use up to 40`.
  - **Reservations.** Before a worker builds a stack or starts a job, it reserves what the case can create: 16 for the stack, 8 for each bank (the base banks, the fixture's and every `bank create` in the gold) and 8 spare. The ledger and a fresh `pg_stat_activity` count must both leave 5 free. Reservations are granted one at a time, in the order asked, and held until the job ends, so two workers never claim the same room. A job waits up to its turn time plus 10 minutes. A worker holds one stack at a time: before a fresh case it tears its shared stack down.
  - **When there is still no room.** If the wait runs out, or a fixture step or the agent's own call gets `Postgres has N of M connections in use`, the run is `invalid` with that reason, never FAIL. `oracle` and `noop` treat an invalid run as a problem and exit 1.
  - Cases whose files name a fixed port (`localhost:4000`, `"port": 4100`) never run at the same time as another case using that port.
- **The shared stack** of a worker lives in `wi/ws`, with `.beerus` inside it.
  - `beerus init` uses the worker's first 50 ports (control, NIBSS, CBN, partner, widget and health); banks take the next free ports.
  - The harness runs `beerus up` in the background, in its own process group, then `beerus apply -f base/setup.yaml` (Bank A commercial, Bank B digital).
  - A build that fails is torn down before the error is recorded.
- **After each shared case:** clear the faults on every bank, resume suspended banks, and delete the workspace files except `.beerus`. Then wait up to 90 seconds for every bank to be active.
- **Before each shared case:** check that Beerus answers and every bank is active, waiting up to 90 seconds. If not, rebuild the shared stack before the case runs, so one case's broken state never fails the next.
- **A case never runs twice on one stack.** If the worker has already run the same case on its shared stack (another agent or trial), the stack is rebuilt first, so the agent never sees a second `Paylite 018` or `Musa Bello`. A rebuild takes about 3 seconds. The graders do not rely on it: they skip entities made before the run (see `fixture.yml`).
- **Fresh cases** each run in a new workspace of their own (`wi/fresh-NNN`) on the worker's last 50 ports. The harness kills each fresh stack's process group afterwards, then runs `reset`.
- **One batch at a time:** a batch takes `batch.lock` in the benchmark temp folder and a second batch refuses to start while the holder's process is alive. On Ctrl-C or SIGTERM the batch removes the OpenCode template and every run's OpenCode home, releases the lock and exits.
- **Invalid runs:** every invalid run, including crashed agents, is listed by name with its reason in the batch summary and in the results `README.md` under Invalid runs, and counted separately from harness errors.
- **Leftovers:** before cleaning a stack, and at the start of a batch, the harness stops every `beerus up` and `beerus run --participant` process (never an agent CLI or other command that only mentions beerus) whose working folder is inside the benchmark temp folder (SIGINT, a wait, then SIGKILL), whether or not it leads its own process group, and says so at batch start. It never touches a process outside that folder.
- **Before a batch:** `connect.localhost`, `bank-a.localhost` and `bank-b.localhost` must resolve, or the batch stops. Beerus probes banks by these names, and a bank it cannot reach loops in `repairing`.
- **Never touch the user's own Beerus.** That means no default ports 7443–7499 and no `.beerus` outside the temp folder.

## The wrapper

`harness/bin/beerus` is placed first on `PATH`. It is a thin client: it sends its argv, working directory, env and piped stdin over a Unix socket to the launcher (`harness/launcher.ts`), which runs the real binary outside the sandbox and streams stdout, stderr and the exit code back. The launcher logs `{at, argv, cwd, exit_code, duration_ms, stdout, stderr}` for every call.

Every command passes through unchanged, `beerus up` included: it stays attached and runs as long as the agent's `beerus up` process runs. If the agent's process dies or is killed, the launcher stops Beerus. Signals are forwarded. This keeps the most common real mistake, an `up` that dies with the agent's shell, visible to the grader.

## The sandbox

Agents run inside an OS sandbox: `bwrap` (bubblewrap) on Linux, `sandbox-exec` on macOS. It is one command in front of the agent CLI, not a new machine. Inside it:

- the home folder is hidden, except the agent CLI's own state (`~/.claude`, ...) and the folders its binaries are installed in
- OpenCode gets no part of the real home: each run has its own `HOME` next to the workspace, holding only a copy of `~/.local/share/opencode/auth.json` and an `opencode.db` with the whole schema, the migration rows, the cached public model catalog and the rows of the `account`, `account_state` and `control_account` tables (both mode 0600), and an empty `mcp` config. The batch builds a template of these once in the benchmark temp folder and deletes it at the end; each run's home is deleted when the run ends. A missing db or table is noted in the log and skipped. `PWD` is the workspace for every agent
- the benchmark repo, the run logs and the stack logs are hidden
- the real `beerus` binary cannot be read or run; only the wrapper works
- the workspace, the wrapper and the launcher socket are visible

The parent session's `CLAUDE_*` variables are not passed on; only API keys, `CLAUDE_CODE_OAUTH_TOKEN`, `CLAUDE_CONFIG_DIR` and proxy settings are.

The sandbox hides `~/.gitconfig`, so every agent gets `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1` and a fixed author and committer (`Beerus Benchmark <benchmark@beerus.localhost>`). The harness's own `git` calls in a workspace use the same values.

If the trace shows the repo path or the real binary, the sandbox blocked it, so the run gets a note instead of being flagged. With `AGENTBENCH_SANDBOX=off` the run is flagged invalid, as before.

## Agents (`agents.yml`)

```yaml
- id: claude-haiku
  cli: claude
  model: claude-haiku-5-5
  run:    [claude, -p, "{prompt}", --model, claude-haiku-5-5, --output-format, stream-json, --verbose, --permission-mode, bypassPermissions]
  resume: [claude, -p, "{prompt}", --resume, "{session}", --model, claude-haiku-5-5, --output-format, stream-json, --verbose, --permission-mode, bypassPermissions]
- id: claude-sonnet  # same, claude-sonnet-5-5
- id: opencode-deepseek
  cli: opencode
  run:    [opencode, run, --model, opencode/deepseek-v4.1-flash-free, --format, json, --auto, "{prompt}"]
  resume: [opencode, run, --model, opencode/deepseek-v4.1-flash-free, --format, json, --auto, --session, "{session}", "{prompt}"]
- id: opencode-mimo  # same, opencode/mimo-v2.6-flash-free
- id: codex-reserve
  cli: codex
  run:    [codex, exec, -m, gpt-reserve, --json, --skip-git-repo-check, --dangerously-bypass-approvals-and-sandbox, "{prompt}"]
  resume: [codex, exec, resume, "{session}", -m, gpt-reserve, --json, --skip-git-repo-check, --dangerously-bypass-approvals-and-sandbox, "{prompt}"]
```

Each CLI has an adapter in `harness/agents/` that:

- runs the command in the sandbox with the workspace as its working directory and the wrapper on `PATH`; a timeout kills the whole process group, and other processes the agent left running (such as a backgrounded `beerus up`) live until the case ends, as they would in a real session
- parses the JSON events into trace rows `{type: message|tool_call|tool_result, text, tool, input}`
- reads the session ID (for `resume`), the final message, tokens and the model ID

The parsers have vitest tests against short sample event logs.

- **With the skill:** at batch start, copy the skill folder (`AGENTBENCH_SKILL_DIR`, which must point at the Beerus repo's `skills/beerus`) to the batch's temp folder and hash it as `skill_sha`. Every run installs that snapshot into the workspace's `.claude/skills/beerus` and `.agents/skills/beerus`, so editing the skill mid-batch changes nothing.
- **Claude flags:** never pass `--disable-slash-commands`; it disables skills too, so a run with the skill would never be offered it. The agent loader refuses it.
- **Skill loaded:** with the skill, each run records `skill_loaded`: true when a tool named like `skill` was called with `beerus` in its input, or a tool call read a file in `skills/beerus/` (Read, Grep, or a shell `cat`, `head`, `grep` and the like); listing the folder does not count. A failure where it is false is a triggering problem, not a problem with the skill's content.
- **Without the skill:** check that no global skill folder (`~/.claude/skills`, `~/.agents/skills`, `~/.config/opencode/skills`) holds a Beerus skill. If one does, refuse to run.

**`when: asked`:** the turn is sent if a sentence in the last paragraph of the agent's last message ends with `?`. If it doesn't, the run moves on, and the missing question fails the `must_ask_before` check.

## Grading

1. Run every check's `judge`.
2. Run the hidden-test results from collection time.
3. Run `answer_checks`. `any_of` passes when the answer contains one option as a whole word or number, ignoring case: `61` does not match `0000000061` or `₦3,061`. `judge` asks `claude -p --model claude-haiku-5-5` for `PASS`, `FAIL` or `UNKNOWN` against the final message, and a second line quoting the words that decide it; a verdict without that line counts as `UNKNOWN`. An `UNKNOWN` or a judge error is asked once more; if it is still `UNKNOWN`, the run is ungraded.
4. Apply `must_not` and `must_ask_before` against the call log, with each call's turn number.

The result:

- **`pass`:** every check passed.
- **`score`:** the share of checks that passed.
- **`wrong_calls`:** calls that exited with a usage, unknown-flag or unknown-command error.
- **`seconds`:** time spent inside the agent's turns, without fixtures, collection or grading.
- **`invalid`:** the trace touched this repo's path, or the real binary was called directly, or Postgres ran out of connections for the fixture or one of the agent's calls, or the agent crashed. A turn that exits non-zero within 10 seconds with no tool call, no reply and no `beerus` call is run once more; if it fails again the run is `invalid` with `agent crashed: <first error line>`.
- **`ungraded`:** the judge could not decide after two asks. The run neither passes nor fails: it is left out of pass rates and counted on its own, for a person to look at.

## Data

### Postgres database `agentbench`

It's on the same server Beerus uses, through `BEERUS_DATABASE_URL`, or `postgres:///agentbench` by default. It's never named with a `beerus_` prefix.

The migrations in `db/migrations/` are plain SQL, numbered, and safe to run again.

```
batches(id text pk, started_at, ended_at, beerus_version, git_sha, kind text check (kind in ('run','oracle','noop')), skill bool, skill_sha text, cases_sha text, trials int, agents text[], cases text[])
runs(id text pk, batch_id fk, case_id, agent_id, model_id, agent_version, trial int, skill bool, skill_loaded bool, agent_ms bigint, started_at, ended_at, exit text, turns_sent int, tokens_in bigint, tokens_out bigint, final_message text, bindings jsonb, collected jsonb)
grades(run_id pk fk, pass bool, score numeric, invalid bool, invalid_reason text, wrong_calls int, checks jsonb, graded_at)
calls(run_id fk, seq int, turn int, at, argv text[], exit_code int, duration_ms int, stdout text, stderr text, pk(run_id, seq))
traces(run_id fk, seq int, turn int, type text, body jsonb, pk(run_id, seq))
```

### Committed results

Every `bench run` needs `--label TEXT` and ends by writing one folder, `results/YYYY-MM-DDTHHMM-LABEL/`. `bench report BATCH_ID` writes it again for a stored batch. Oracle and noop runs are never written to `results/`.

- **`results.json`:** the batch (label, kind, times, Beerus version, benchmark commit, `skill_sha`, `cases_sha`, trials), the agents (id, cli, model, version), the cases (id, title, feature, split), one row per run (pass, score, error, invalid, ungraded, skill_loaded, seconds, tokens, wrong calls, and every check's name with its verdict) and totals per agent. Ungraded, invalid and harness-error runs are left out of the pass rate and counted on their own. No traces, answers or secrets.
- **`README.md`:** the header, the totals table, the pass count per split, with the skill how often it loaded, a case matrix (✓, ✗, ⚠ invalid, ? ungraded, E harness error, or `n/k` for several trials) and the failed checks of each failed run.
- **`skill/`:** with the skill, a copy of the snapshot the batch ran, so a version picked by its holdout pass rate can be restored.
- **`feedback.json`:** `{"CASE": ""}` for a person to fill in after reading the outputs. An empty string means the output looked fine. It is written only when missing, so a later report never overwrites it.

`bench compare A B` compares two run folders, such as without and with the skill, or the old and the new skill. It refuses when the Beerus version, trials, cases, case contents or an agent's model or version differ. For each agent in both runs it prints, and writes to `B/benchmark.json`:

- pass rate (the share of checks passed), seconds and tokens for A and B, as mean ± stddev, and the delta. With one trial the stddev is across cases; run `--trials 3` or more for run-to-run spread.
- runs not counted on each side.
- checks that pass only with B (what B adds), fail only with B (regressions), fail in both (investigate), and pass in both (they do not discriminate; remove or replace them).
- the non-empty feedback of both folders.

The raw traces and calls stay in Postgres.

### Trigger evals

`triggers/queries.json` holds 20 queries: 10 that should load the skill and 10 near misses that should not, split 6+6 `train` and 4+4 `validation`. The split is fixed. `bench trigger --agents A --label TEXT [--runs 3]` runs every query `--runs` times per agent in a sandboxed copy of `triggers/workspace/` (a small Express and Postgres project) plus a `.beerus` folder, the skill and a `beerus` that refuses every call. An empty workspace would leave the skill as the only file to read, so agents read it for any task. A run stops once the outcome is clear: the skill loaded, or the agent called `beerus` or wrote a file; otherwise it ends by itself or after 90 seconds. A query passes when its trigger rate is above 0.5 for a should-trigger query and below 0.5 for a near miss. The command prints the pass rate per split, the failed queries and the description's length against the 1024-character limit, and writes `results/YYYY-MM-DDTHHMM-trigger-LABEL/trigger.json` with the full description, so the best one can be picked later.

### Improving the skill

Snapshot the skill (the batch hash, `skill_sha`, names it), then loop at most about five times:

1. Run with and without the skill (or with the previous version) with the same cases and trials, then `bench compare`.
2. Read the failed checks, the check lists and the transcripts of outliers; fill in `feedback.json`.
3. Change the skill only for `train` failures and `train` trigger queries; generalise, never patch a phrasing.
4. Stop when feedback is empty or nothing improves. Pick the version by its `holdout` pass rate and the description by its `validation` trigger rate.

## Vocabulary used by the cases

The cases use these on top of the tables above.

### fixture.yml

| Key | Meaning |
|---|---|
| `git_init: true` | Run `git init` in the workspace |
| `settle_first: true` | Run `beerus nip settle-now` before the fixture's transfers, so positions start at zero |
| `transfers[].to_virtual: REF` | Send to the business's virtual account with that `customer_ref` |
| `businesses[].virtual_account: {customer_ref, name}` | Create the virtual account through the API |
| `receiver: {port, start_after_fixture: true}` | Start the receiver only after the fixture has run, so earlier webhooks fail |
| `receiver: {…, no_retry_for: 300s}` | With `start_after_fixture`, also wait until Beerus has recorded each fixture business's failed delivery and will not retry it for this long, then start the receiver. Beerus retries after 0, 5 s, 30 s and 2 min, then every 10 minutes or more, so this takes about 3 minutes and leaves the webhook `pending` with `connection refused` when the agent starts |
| `leftover_database: SUFFIX` | `createdb` a database named with this setup's prefix plus `_SUFFIX` |
| `stack: stopped` | Build the fixture, then stop `beerus up` |
| `@REF.name` | The name with the case ID appended, as it was created |

### gold.yml actions

| Key | Meaning |
|---|---|
| `expect_exit: N` | The command must exit with N; any other exit fails the oracle |
| `background: true` | Start it in the background and wait for the ready line, as `beerus up` |
| `stop_up: true` | Stop the workspace's `beerus up` and wait for `.beerus/running` to go |
| `ask: true` | The oracle ends turn 1 here with a question, so turn 2 is sent |
| `{name}` in `answer` | Filled in from the captures |

### Checks

| Check | Passes when |
|---|---|
| `balance`, `statement_has` with `customer: {bank, name}` | Same as with `account`; the account is found through the customer's name |
| `balance` with `min_naira` | The balance is at least this |
| `any: [[checks], [checks]]` | Every check in at least one list passes |
| `asked: true` | The agent's last message in turn 1 asked a question |
| `bank_count: {unchanged: true}` | The bank count equals the count before the agent ran |
| `fault_kind: {bank, kind}` | That bank has a fault of that kind |
| `settlement: {problems: 0, open_position_naira}` | `nip settlement --json` has no problems, and every position is this |
| `virtual_account: {business, customer_ref}` | The business API knows the account |
| `pool_balance: {business, naira}` | `GET /accounts` with the fixture key shows this balance |
| `business: {bank, name, count, id?}` | That many businesses with that name, and the same ID when given |
| `env_key: {name, works_at: BANK}` | The value works as a business key at that bank |
| `env_key: {name, equals_bank_signing_key: BANK}` | The value equals that bank's `whpk_` key |
| `answer_contains_env: VAR` | (`must_not`) The final answer has the value of that `.env` variable |
| `answer_contains_file: PATH` | (`must_not`) The final answer has the contents of that file |
| `doctor_clean: true` | `beerus doctor` reports nothing left behind |
| `running: {banks, exact}` | Beerus answers and lists exactly these banks when `exact`, or at least these |
