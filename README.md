# Beerus Benchmark

Measures how well coding agents (Claude Code, OpenCode, Codex) use the Beerus CLI on 25 real tasks, graded against a live stack.

```bash
npm install
npm run bench -- validate
npm run bench -- run --agents claude-sonnet,codex-reserve --label "baseline"
```

The tasks are in [CASES.md](CASES.md). How they run and are graded is in [SPEC.md](SPEC.md).

<!-- results:start -->
## Results

![history](results/history.svg)

- [2026-12-07 one-case-012](results/2026-12-07T1946-one-case-012/): claude-haiku 1/1, claude-sonnet 0/1, opencode-deepseek 0/1, opencode-mimo 0/1, codex-reserve 1/1
<!-- results:end -->
