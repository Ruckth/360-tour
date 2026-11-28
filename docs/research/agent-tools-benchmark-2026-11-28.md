# Agent tools benchmark (2026-11-28)

The question: which of the 26 proposed agent tools are worth adding for Claude Code (Opus 5.5) and Codex (`gpt-6.2-sol`, high reasoning) on this repo?

## Shortlist

**Already in place:** git worktrees (T3 + `worktree:setup`), `gh`, `rg`, Docker, the Convex CLI, T3 Code.

**Skipped because they overlap something here or don't fit the stack:**
- jj (confusing alongside T3 worktrees)
- Repomix (about 2k files is too big for one read)
- Beads, Task Master, Basic Memory, Linear (Atiz tickets, `docs/plans` and agent memory cover this)
- tmux, Overmind, just (`local-dev.mjs` and the harness's background tasks cover this)
- Testcontainers (the backend is Convex, not Postgres)
- E2B, OpenRouter, MCP gateways, Langfuse (local subscription CLIs; there is no API traffic to route or trace)

**Benchmarked:** ast-grep 0.51.3, Serena 2.1 (MCP), Lefthook 2.2.4, ccusage 20.1.2 (measurement only).

## Method

Every run started from a fresh worktree at `0f5e0d1f`, with an APFS clone of `node_modules`, 4 runs at a time.

**Agent commands:**
- Claude: `claude -p --model opus --strict-mcp-config`
- Codex: `codex exec -m gpt-6.2-sol --json`

**Conditions:**
- "with" = the tool is available plus a one-line hint in the prompt.
- "without" for ast-grep = the binary is hidden behind a shim.
- "without" for Serena = no MCP server.

The Serena cache (1,567 TS files, 58 s, 153 MB) was built once and copied into each run.

**Tasks** (each checked by a script):
- **T1, find references:** list call sites of `getLocalizedResort` from `public-content.ts`. A second module exports the same name, so plain grep is a trap. Scored file:line against a hand-checked answer list of 6.
- **T2, structural rewrite:** add `staffWeekdayDate` and replace 15 calls of `staffDate(x, { weekday: true })` in 8 files, fixing imports. Checked with ast-grep counts and `tsc`.
- **T3, rename:** `isoToDate` to `parseIsoDate`, 35 references in 13 files. Checked from the diff and all 3 `tsc` projects.

## Results

All 32 runs passed. Each row is the mean of 2 runs.

| Task | Agent | Condition | Seconds | Input tokens (k) | Tool used (calls) |
|---|---|---|---:|---:|---:|
| T1 refs | Claude | none | 27 | 199 | – |
| T1 refs | Claude | Serena (repl) | 31 | 195 | 0 |
| T1 refs | Claude | Serena (tools) | 27 | 199 | 0 |
| T1 refs | Codex | none | 89 | 424 | – |
| T1 refs | Codex | **Serena** | **42** | **289** | 3 |
| T2 rewrite | Claude | none | 57 | 308 | – |
| T2 rewrite | Claude | ast-grep | 57 | 330 | 1 |
| T2 rewrite | Codex | none | 928* | 1,769* | – |
| T2 rewrite | Codex | ast-grep | 739 | 2,830 | 7 |
| T3 rename | Claude | none | 114 | 321 | – |
| T3 rename | Claude | Serena / ast-grep | 52–103 | 177–305 | 0 |
| T3 rename | Codex | none | 635 | 2,712 | – |
| T3 rename | Codex | Serena | 842 | 3,871 | 4.5 |
| T3 rename | Codex | ast-grep | 548 | 2,479 | 4.5 |

\* One run hit the 20-minute timeout after it had finished the edit, so its tokens weren't recorded. The other run took 655 s and 3,539k tokens.

Claude cost about $0.17–0.34 per run. Codex input was about 95% cache hits.

## Findings

1. **Serena helps Codex with "who calls X".** Both runs were 2.1x faster and used 32% fewer tokens with Serena. It didn't help Codex on renames, where verification dominated the run time.
2. **Claude ignores Serena.** It made 0 MCP calls in 8 runs across both of Serena's interfaces, even with the hint in the prompt. It used grep and still got 100%. This matches the arXiv 2608.13568 finding that agents seldom pick LSP tools.
3. **ast-grep had no measurable effect.** The agents used it when hinted, but at this size (≤15 call sites) `rg` plus edits is as fast. Keep it installed and mentioned in AGENTS.md for larger codemods.
4. **The biggest Codex cost is verification, not navigation.** Codex follows the AGENTS.md tiers: it reads ARCHITECTURE.md and the Convex guidelines, runs `worktree:setup`, then runs `check:fast` and vitest after edits. That accounts for about 80% of its 9–15 minutes on T2 and T3. `bun` isn't on PATH, so Codex also spends steps finding it through `npx`. Claude skipped all of this and finished in about 1 minute.
5. **Lefthook is cheap enough to run on every commit.** In a scratch clone:
   - Pre-commit (ESLint on staged files plus incremental app typecheck) took 3.4–4.1 s.
   - Running all 3 typechecks at commit took about 12–14 s, too slow for frequent agent commits, so the tests and Convex typechecks moved to pre-push.
   - Pre-push (2 typechecks, oxlint, unit tests) took about 36 s.
   - Both a type error and a lint warning were blocked at commit.
   - A branch without `lefthook.yml` only warns, and the commit goes through.

## Decisions

| Tool | Decision | Setup |
|---|---|---|
| Lefthook | **Add** | Pinned devDependency; `lefthook.yml` in the repo. `bun install` runs lefthook's postinstall, which writes the shared `.git/hooks` once for every worktree. |
| Serena | **Add for Codex only** | `uv tool install -p 3.13 serena-agent`, plus a `[mcp_servers.serena]` entry in `~/.codex/config.toml` with `--context=codex --project-from-cwd`. `.serena/project.yml` is committed (TypeScript; without it Serena guesses "vue"). |
| ast-grep | **Keep installed (brew), with a hint in AGENTS.md** | `brew install ast-grep`. Use `-l ts` and `-l tsx` as separate passes. |
| ccusage | **Use for measurement** | `npx ccusage@latest claude session` and `npx ccusage@latest codex session` |
| Serena for Claude | Don't add | Never called. |

**Follow-ups worth more than any tool:**
- Install the pinned Bun globally (`.bun-version` 1.4.5) so agents stop searching for it.
- Consider adding a lighter tier to AGENTS.md for mechanical edits, for example "rename or codemod: `check:fast` only", so Codex doesn't run the Tier 2 verification on every small change.
