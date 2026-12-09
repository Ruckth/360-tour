# Local development and isolated PR Previews

Root owns shared/production operations and Preview deletion.

## One persistent local command

Use Node 22 and install with `bun install --frozen-lockfile`. Create **ignored mode-600 `.env.dev.local`**, containing only:

```dotenv
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=<matching real Clerk test publishable key>
CLERK_SECRET_KEY=<matching real Clerk test secret key>
CLERK_JWT_ISSUER_DOMAIN=<matching real HTTPS issuer>
LOCAL_DEV_OWNER_EMAILS=<explicit comma-separated test-owner emails>
LOCAL_DEV_PORT=3000
```

The three Clerk fields must identify the same active test tenant, with its `convex` JWT template and audience `convex`. Sign in through Clerk with a configured test owner account and activate its owner grant. The dev command never impersonates a user or creates a shared owner. An invalid tenant, template or owner remains an actual auth failure.

```sh
bun run dev
# Ctrl-C stops Next, the Convex CLI and its backend; data survives.
bun run dev                 # same backend/data, nonempty seed refusal is expected
```

The command refuses inherited Convex deploy keys, targets and override tokens **before launching anything**. Its private selector file is rebuilt from a validated anonymous state record; even stale CLI dotenv selectors cannot choose a shared target. Unset those variables; do not substitute a shared URL. It reads only `.env.dev.local`, never ordinary dotenv files for deployment selection. Next receives explicit local URLs, the Clerk fields and disabled external-service/deploy values, which prevent its dotenv loader from restoring business credentials. Dev `HOME` is private and contains no normal Convex login. Anonymous Convex can contact Convex infrastructure for binary download/anonymous provisioning; it creates no project Preview and requires no paid upgrade or deploy key.

Private `.local-dev/` belongs to this checkout: a realpath ownership marker, exclusive invocation lock, stable free ports, isolated CLI project and home, SQLite/storage, mode-600 config and mode-700 directory. The CLI project's supported `convex.json.functions` path points at the real checkout source; Convex watches/updates it directly and generates the existing JS/declaration format. The node_modules link contains no state. CLI dotenv writes stay under `.local-dev/backend`, not the ordinary app env. Only downloadable Convex binaries/dashboard share this checkout's private `output/convex-cache`; deployment/config/auth homes stay isolated. Next dev uses its supported webpack mode and binds `localhost`, matching the Clerk development origin. Do not copy this state between checkouts. A second invocation fails on the lock. After an uncatchable crash, first verify that **this invocation's** processes stopped, then remove only its stale `.local-dev/lock`. No reset command exists. Do not remove the state directory as a routine restart procedure. Occupied ports and malformed/transplanted state fail; they never select another backend.

The command configures its anonymous loopback backend's Clerk issuer, invokes the atomic `maintenance/seed:seedAll` with `demo-resort`, and calls `auth/owners:grantOwner` for the configured emails before starting TanStack Start. The seed checks every schema table before its first write. Its exact nonempty refusal retains the database. Every other error fails startup. Signal or child failure stops owned process groups and releases the lock. Backend source/type errors use Convex's normal watch-and-retry behavior. A successful backend deployment is required before the frontend starts.

`bun run dev:convex` remains a low-level command for deliberately configured operator sessions; it does not provide this isolation. `bun run seed` remains an explicit operator mutation and is not needed for local startup.

## Focused tests and full coverage

```sh
VITEST_MAX_WORKERS=2 bun run test:pure             # pure rules and Node tests
VITEST_MAX_WORKERS=2 bun run test:dom pos-order-recovery
VITEST_MAX_WORKERS=2 bun run test:convex adminChat
VITEST_MAX_WORKERS=2 bun run test:unit             # ALL four projects, queued; former default preserved
VITEST_MAX_WORKERS=2 bun run vitest --project dom  # focused watch mode
bun run test:guards                              # serial CLI and repository guards
bun run test:booking-ui                          # component/browser checks, same harness
bun run test:e2e                                 # isolated backend, Start build, real Clerk E2E
```

The projects partition the former `tests/unit/**/*.test.ts` and `convex/**/*.test.ts` defaults exactly once. Existing `happy-dom`/`edge-runtime` declarations choose DOM/Convex projects; CLI/process-spawning and repository-wide guards run in a serial Node `guards` project with a 60-second default timeout; other tests run in Node `unit`, including pure backend leaves. DOM and Convex retain the real rate-limiter component setup and existing backend harness. Unknown environment declarations fail configuration. No tests, assertions, coverage paths or explicit archive budgets are dropped; floating-promise coverage uses type-aware oxlint and ESLint retains untyped architecture checks. `test:unit` retains its historical full-suite meaning so `verify`, CI and integration keep full default coverage.

## Vercel Preview ordering and root configuration

The root correction pins Convex **1.50.0**. Its deploy command runs `--cmd` **before** pushing functions; `--preview-run` runs **after** the push. Thus `convex deploy --cmd 'bun run build' --preview-run ...` can statically cache an empty catalog. The current `bun run vercel-build` Preview path instead:

1. Validates Vercel Git Preview metadata for `Ruckth/360-tour`, a non-default branch and the exact configured project-scoped Preview Deploy Key (`preview:<team>:<project>|…`). Personal, project-admin, concrete-deployment and production keys are refused.
2. Uses installed `convex deploy --preview-name <exact-branch> --cmd 'node scripts/preview-capture.mjs'`. After claim/default inheritance, that pre-push command resolves the exact branch identity and inspects `convex env list` privately. It rejects nonempty business-provider variables before any function push, then captures the canonical URL in a private temporary file; it never builds or seeds. A rejection can leave a claimed empty deployment, but installs no functions/crons. The CLI then pushes backend/components.
3. Resolves the same branch using installed `convex dashboard --no-open --preview-name <branch>` (metadata only; no browser is opened). The CLI's `authorize_preview` selection is restricted by the project Preview key in a fresh private HOME and a mode-600 explicit env file containing only that Preview key. An empty env file hides `process.env.CONVEX_DEPLOY_KEY` in the pinned CLI and is not valid. Its strict `https://dashboard.convex.dev/d/<deployment-name>` identity must map to exactly the captured canonical cloud URL. Production `wary-toad-189`, shared dev `optimistic-turtle-573`, custom/noncanonical URLs and conflicting selectors are refused.
4. Calls the unchanged atomic seed through that same authorized branch selection. Empty seeds once; an exact nonempty refusal preserves existing Preview state on pushes/rebuilds. All other failures stop the build. Seed output/guest credentials are captured privately and discarded, not printed.
5. Builds the TanStack Start frontend with the verified URL, after the seed completes, and with deploy/provider/telemetry credentials pinned empty in the build subprocess so dotenv cannot restore them. `SITE_URL` and `NEXT_PUBLIC_SITE_URL` use the current Vercel Preview URL. Failure never falls through to a frontend build. Temporary target/config files are removed.

`--preview-name` requests server-side reuse atomically; `--preview-create` deliberately deletes/recreates and is forbidden in this workflow. The old pinned 1.34.1 CLI did not support reuse; actual successive pushes exposed this before acceptance. A real installed-CLI loopback test now asserts `claim_preview_deployment` sends the exact branch and `reuse: true`. Explicit `env list --include-values` is captured privately for the pre-push guard; the new CLI may otherwise show names only to an agent. Anonymous local startup uses its isolated selection directly, without the now-deprecated `--local` flag.

The existing Vercel Git integration is the workflow; there is no duplicate GitHub deploy job, personal-token CI or new cloud framework. Root owns these **external operations**, not the implementer:

- Keep Vercel's existing **Preview-only** `CONVEX_DEPLOY_KEY` project Preview key. Verify its team/project scope; no token request, key value disclosure or quota upgrade is required.
- Set Preview-only nonsecret `CONVEX_PREVIEW_TEAM`, `CONVEX_PREVIEW_PROJECT`, and `CONVEX_PREVIEW_DEFAULT_BRANCH` to the actual Convex slugs and Git default branch. Expose Vercel Git system variables. Keep the build command `bun run vercel-build` (also set in `vercel.json`). No production environment change is part of this PR.
- Set the matching test Clerk frontend variables in Vercel Preview and the matching `CLERK_JWT_ISSUER_DOMAIN` through Convex project **Preview defaults** before the first push. Validate the tenant, JWT template and Clerk domains. Remove business credentials from Preview defaults before claiming a deployment, since crons and routes become active on push. Preserve dev and production configuration. Keep model, social, email, payment and refund providers disabled for acceptance.
- After the Preview seed completes, grant the test owner through `auth/owners:grantOwner` on that deployment and sign in to claim. Temporary-owner QA requires an existing claimed owner so the run can revoke its temporary grant.
- After reviewing/merging the stack, trigger one authorized Preview. Verify its dashboard project/type/branch identity against production/shared-dev baselines; inspect actual seeded catalog, real Clerk owner and nonstaff access, a local-only durable write and a second push/rebuild retaining that write without reseed. Verify Next's rendered catalog is populated on its first build. Root owns actual Preview creation, live acceptance, GH/Vercel environment settings and any eventual production cutover.

The Production branch of the build wrapper deploys and then builds the selected frontend with an explicit production deployment-key guard and **never seeds**; `FRONTEND_ONLY_CONVEX_URL` instead builds only the frontend against the existing production backend. This PR does not establish production deployment/ordering acceptance. Backend deploy success followed by seed/build failure leaves the isolated Preview for diagnosis and a later retry; it never deletes it.

Primary references checked alongside installed source/help: [Convex Vercel integration](https://docs.convex.dev/production/hosting/vercel), [deploy command](https://docs.convex.dev/cli/reference/deploy), [dashboard metadata command](https://docs.convex.dev/cli/reference/dashboard), [local deployments](https://docs.convex.dev/cli/local-deployments), [functions-path configuration](https://docs.convex.dev/config/convex.json), [Vitest projects](https://vitest.dev/guide/projects), [Vercel system variables](https://vercel.com/docs/environment-variables/system-environment-variables) and [Vercel Git integration](https://vercel.com/docs/git). Installed behavior is authoritative for this pinned lockfile; recheck the ordering and CLI formats on upgrade.

## Preview cleanup

`.github/workflows/convex-preview-cleanup.yml` (`scripts/convex-preview-cleanup.mjs`) deletes the Convex Preview of a merged or deleted branch, with a daily sweep for PRs closed without merging. A manual dispatch is a dry run unless `dry_run=false`.
