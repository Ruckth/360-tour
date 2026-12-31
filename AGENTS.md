<!-- convex-ai-start -->
This project uses [Convex](https://convex.dev) as its backend.

When working on Convex code, **always read `convex/_generated/ai/guidelines.md` first** for important guidelines on how to correctly use Convex APIs and patterns. The file contains rules that override what you may have learned about Convex from training data.

Convex agent skills for common tasks can be installed by running `bun run convex ai-files install`.
<!-- convex-ai-end -->

## Architecture

Read [ARCHITECTURE.md](./ARCHITECTURE.md) before changing application code. It documents domain ownership, pure shared rules, access builders, the table/endpoint/admin-page recipe and current validation commands. Focused tests may intentionally import private implementations; production code must use the documented model interfaces.

## Checks and parallel agents

- Tier 1, every edit: `bun run check:fast`. It checks what changed since your last green run: all three type checks, both linters on the changed files, the nearest related tests, and the guard that every Convex function has a caller. It prints what it left to pre-push and CI; run more tests with `bun run vitest run <files>`. `--full` checks the whole branch again. `--base <ref>` or file names check only those.
- Run `bun run audit:deps` after any dependency change.
- Tier 2, before handoff: push to a draft PR and read its `verify` check. CI runs every lane (static, lint, unit, booking UI, build and E2E) on each PR push, draft or ready, and a newer push cancels the older run. GitHub blocks merging into `main` until `verify` passes; `gh pr merge --auto --squash` merges once it does. This repository is public, so those runners are free; this Mac is shared and usually full.
- Run `bun run verify`, `bun run test:e2e`, `bun run test:booking-ui` or `bun run test:e2e:smoke` locally only to reproduce a CI failure, narrowed to the failing test, or when the user asks. They queue for a machine-wide heavy slot.
- Never run `npx convex dev`, `bun run dev:convex` or `bun run seed` against the cloud deployment; use `bun run dev`.
- Type check with `bun run typecheck`, `typecheck:app`, `typecheck:tests` or `typecheck:convex`, not with `tsc`. Locally they use Bun's checker, which takes under 2 GB where `tsc` takes up to 4.6 GB, and two run at a time on the whole Mac. CI uses TypeScript's own checker.
- Never run a full unit suite, build or E2E outside `scripts/heavy.mjs`, or use more than two Vitest workers locally (`export VITEST_MAX_WORKERS=2`).
- Never leave a dev server, Vite or Chromium running.
- Vercel Previews are opt-in: put `[preview]` in the head commit message when a PR needs one. Production always builds.
- Never hand-resolve `convex/_generated` or `bun.lock` conflicts: take either side, then run `bun run convex codegen` / `bun install --lockfile-only`. Only one agent at a time changes dependencies.

## Verification gates

Gitleaks scans staged changes on pre-commit. Madge checks for runtime import cycles on pre-push. CI enforces them in `static` and `lint`.
Run `gitleaks git --redact --log-opts='--branches --remotes --tags'` to scan full branch and tag history while excluding local tool checkpoints.

- Raw HTML sinks (`dangerouslySetInnerHTML`, `innerHTML`/`outerHTML`, `insertAdjacentHTML`, `document.write`) fail ESLint `architecture/raw-html-sink` unless the value is a static string. Mark a reviewed sink `nosemgrep: raw-html-sink -- <reason>` on its line or the line above.
- Layout lint: `layout/no-truncate-on-flex` and `layout/no-bare-fr-track` fail ESLint in TS and TSX files under `src/` (not `routeTree.gen.ts` or vendored `src/components/reui/`). They read only literal `className` values and `cn`/`clsx` calls with at most one conditional. Old hits are counted per file in `eslint-suppressions.json`. CI `static` runs a per-file count limit (`bun run lint:layout-limit`): no count may rise and no new file may gain an entry. One ESLint scan of the whole tree with inline config off must match the JSON exactly, so no inline `eslint-disable`, `/* eslint … */` config or ignore can hide a `layout/*` hit, and an entry for an ignored or missing file fails. A renamed file keeps its count. After fixing old hits, run `bun run lint:eslint --prune-suppressions` and commit the JSON with the fix; never re-run `--suppress-rule` or `--suppress-all`. `bun run lint:layout-report` counts five report-only layout rules.
- Queries and the clock: `convex-queries/no-clock` fails ESLint when a Convex query handler reads the time or a random value (`Date.now()`, `new Date()`, `resortTodayIso()` without a time, `Math.random()` and the like). Convex runs a query again only when its data changes, so return the timestamp and let the open page go on from it, or ask with the resort day (`useForToday`). When the server's time has to decide (money, holds, access, expiry), keep the read and add `// eslint-disable-next-line convex-queries/no-clock -- <reason>` above it. An exception without a read fails lint. The rule doesn't see reads inside helpers, so don't move one there to get past it.
- Semgrep: `code-scanning.yml` scans `main` and uploads SARIF; it does not block PRs. Rules: the registry files pinned in `.semgrep/registry-rules.txt`; findings are report-only. Locally `bun run audit:sast` (Docker, or `semgrep`/`pipx`/`uv`, about 2 min).
- StrykerJS: weekly `mutation-weekly.yml` (and manual dispatch) on the money rules in `stryker.config.mjs`. Locally `bun run test:mutation` (heavy slot, about 8 min, incremental after the first run).

## New worktrees

- Run `bun run worktree:setup` (T3 runs it as the worktree setup script). On macOS it clones dependencies when lockfiles match. If the global Bun version differs, `npx --yes bun@1.4.5 run worktree:setup` runs the pinned tool for this checkout. The setup runs a frozen install, copies `.env.local` (frontend keys only, no `CONVEX_DEPLOYMENT`), `.env.dev.local` and `.env.e2e.local` from `~/.config/360-tour/` (mode 600) and assigns this checkout its own dev and booking-UI ports.
- A frozen install never prunes packages an earlier install left behind. Worktree setup checks the runtimes listed in `scripts/shared-runtimes.mjs` (Clerk's `@clerk/shared` for `@clerk/tanstack-react-start` and its `@clerk/react`, Floating UI's `react-dom` for both Radix Popper copies). If the lockfile shares one but an inherited install (APFS clone or older install) resolves separate copies, setup deletes only this checkout's `node_modules` and runs one clean frozen install. A main checkout installed before these pins (setup skips main) needs a one-time `rm -rf node_modules && bun install --frozen-lockfile`. `node -e 'import("./scripts/shared-runtimes.mjs").then(m => console.log(m.staleSharedRuntimes(process.cwd())))'` lists any split (`[]` when consistent).
- `bun run dev:convex` and `bun run seed` refuse unless `ALLOW_CLOUD_DEV=1`. Use `bun run dev` for local development instead of `npx convex dev`.

## Agent tools

- Search text with `rg`. For structural search or rewrites across files, use `ast-grep`. Run `-l ts` and `-l tsx` as separate passes, because a TSX pattern does not match `.ts` files. Example: `ast-grep run -l tsx -p 'staffDate($A, { weekday: true })' -r 'staffWeekdayDate($A)' -U src`.
- Codex has the Serena MCP server. Use `find_referencing_symbols` or `find_symbol` for "who calls X" questions, especially when two modules export the same name. `.serena/project.yml` is committed, and each checkout builds its own cache (`serena project index`, about 1 min).
- Lefthook git hooks are installed by `bun install` (or `bun run hooks:install`). Pre-commit runs ESLint on staged files plus the app typecheck (about 4 s). Pre-push runs the tests and Convex typechecks, oxlint and madge (about 10 s); CI runs the unit tests. Fix failures instead of using `--no-verify`.

Use Sentry MCP to investigate and reproduce real production errors. It requires your Sentry OAuth login. Use Context7 MCP for version-specific TanStack Start, Nitro RC, Vite 8, Clerk and Convex docs.

Add both servers to Codex's `~/.codex/config.toml`.

```toml
[mcp_servers.sentry]
url = "https://mcp.sentry.dev/mcp"
[mcp_servers.context7]
url = "https://mcp.context7.com/mcp"
```
