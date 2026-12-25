# Architecture and feature recipe

Read this before changing application code. ESLint (`architecture/ownership`, `architecture/raw-html-sink`) and `tests/unit/architecture-guards.test.ts` enforce the rules below on the current source.

## Frontend entry

TanStack Start is the only frontend entry. It lives in `src/start-app`, with flat file routes in `src/start-app/routes`. Shared views live in `src/components`, import auth/intl/hydration directly from `@clerk/tanstack-react-start`, `use-intl`, and `@tanstack/react-router`, and import shared router/image infrastructure (`image`, `link`, `navigation`, `search`) through `@/platform`. The Start adapter caches raw anonymous villa data across locales. Fresh entries last 60 seconds, then can serve for an additional hour while a worker refreshes them. Guest and admin contract tests exercise redirects and access behavior.


Use Bun 1.4.5 with Node 22. Run `bun check` to type-check the app, tests and Convex, then run lint. Run `bun run test:e2e` to build and exercise Start with the local seeded backend and Clerk test identities, then run `bun run bench:routes` to check route JavaScript sizes against the resulting assets. The [Preview QA instructions](tests/e2e/preview-qa.md) cover the authenticated workflows.

`bun run dev`, `bun run build` and `bun run preview` serve Start, and `bun run verify` builds it. On Vercel, `vercel.json` selects the Other framework preset (`"framework": null`) so the Nitro Build Output API is used, and `bun run vercel-build` builds Start. The build takes the Convex URL from the verified deployment callback. `FRONTEND_ONLY_CONVEX_URL` builds only the frontend against an already deployed backend, with no Convex deploy or seed: production accepts only the production URL, Preview only a preview URL. Vercel runs the Nitro function on Bun 1.4.x by default. The protected Start Preview passed on Bun 1.4.4. Set `START_SSR_RUNTIME=node` on an individual build to use the Node 22 fallback. The public build keys are listed in `vite.start.config.ts`.

### Shared public pages

`src/start-app/shared-pages.ts` lists the public pages (home, villas, services, experiences, terms, privacy, find my trip, in every language) that Vercel's CDN may keep, so a visit doesn't wait for a server to start. Every other answer stays `private, no-store`. A page's loader sets `SHARED_ANSWER_HEADER` only after every read behind it succeeded; the wrapper in `server.ts` turns that into caching headers only for a 200 without a query or a new cookie. Keep a listed page's HTML free of anything from the visitor: query, cookie, sign-in state, today's date.

- A stored page skips the server, so the same file generates the edge rules that send a visitor to their language and drop ad parameters (`vite.start.config.ts`). `locale-memory.ts` saves the language in the browser. `tests/unit/shared-pages.test.ts` holds the edge rules to `siteRedirect`'s answers.
- A staff edit guests can see clears the copies: Convex calls `/api/internal/villa-cache` for a villa or the service list. This needs `START_VILLA_INVALIDATION_SECRET` on the site and, with the same value, `START_VILLA_INVALIDATION_ORIGIN` and `_SECRET` on Convex. Without the site's secret, copies of villa and service pages answer for at most an hour after the first minute instead of a day.
- A new write to villas or services that guests can see must schedule the same call (`convex/catalog/private/villaInvalidation.ts`).

## Ownership and useful interfaces

| Owner | Responsibilities |
| --- | --- |
| `convex/auth` | Identity, staff grants, capabilities, admin policy and access builders |
| `convex/branches` | Branch identity, issuer details, lifecycle, and branch access checks |
| `convex/catalog` | Properties, tour scenes, property media uploads and OTA rates |
| `convex/bookings` | Stays, availability, date blocks, iCal, stay payments/refunds and Stripe |
| `convex/services` | Services, staff/rosters/time off, appointments and their finance |
| `convex/pos` | Orders/lines/payments/refunds, customers, tills, displays and approval requests |
| `convex/commerce` | Product catalog, branch stock and its movement ledger, supplier purchasing, lot custody and stock reservations |
| `convex/marketing` | Campaigns/links/attribution, coupons, affiliates, credits and service profitability. Finance owns effective-dated service costs and monthly service accounts. |
| `convex/messaging` | Conversations/messages, guest credentials, durable channel ingress and delivery |
| `convex/concierge` | Turn orchestration, context, prompts, model/tool execution |
| `convex/settings` | Configuration, cashier rules, configuration and record history |

Each domain owns `tables.ts`, endpoint registrations and its ctx implementations. Other backend domains import **only `model.ts`**, including for types. A model is a small, named interface over actual plain implementations; private implementation files may compose useful internal seams. Do not add forwarding endpoints or a generic architecture framework. Registrations belong to their domain, never a new root or `lib` file. Maintenance scripts/seed scenarios live under `convex/maintenance`; focused tests and harnesses may cross private seams intentionally. Production never imports tests.

`convex/schema.ts` assembles domain tables; `http.ts` assembles routes and the messaging ingress factory; `crons.ts` registers schedules. `auth.config.ts` and `convex.config.ts` configure the backend. Root declaration files supply types. The only current `convex/lib` infrastructure is `maintenance` and invocation-scoped `readBudget`. Do not put new business ctx implementations there. A real new infrastructure need requires a deliberate, tested ownership decision, not broad directory exemptions.

`convex/shared` owns pure rules: money/rounding, fixed UTC+7 resort time, dates, phone, pricing, overlap, scheduling and time off. It receives data and returns results, with no server ctx, environment, network, registration builders, backend lib or browser implementation. Its runtime imports are shared leaves, `convex/values` validators and the existing pure `libphonenumber-js/min` parser. Generated data-model imports must be type-only. New external shared dependencies need an explicit purity review. Browser Date adapters and Intl presentation stay in `src`; database reads and side effects stay in the owning backend domain. Use `shared/pricing.calculateDirectQuote` for actual quote calculations and `shared/money` for integer **satang** and basis points. Do not duplicate financial policy in UI fixtures.

Browser code imports `convex/shared`, generated `api` references and generated data types, plus the Convex client SDK. Never import backend `model`, `private`, endpoint or `lib` code into `src`, even as types. Use `FunctionArgs`/`FunctionReturnType` and `Doc`/`Id` when needed. Backend code never imports `src`. Components call `useQuery`, `useMutation`, `useAction` or a real Convex client directly. Keep the mandatory Clerk provider, real empty/error states and existing per-record tokens; do not add optional clients, demo success or backend wrappers.

A staff page people leave and come back to can read through `useKeptQuery` / `useKeptQueryStatus` (`src/shared/convex/kept-queries.tsx`): its last read stays subscribed for two minutes after the page closes, so returning shows current data without a loading state. `AdminShell` owns the kept reads and drops them at sign-out. Leave out reads that are large or change with every sale (low stock, reports), and paged reads, which can't be kept.

Only **`convex/auth/model.ts`** imports raw public builders. Endpoint files use its explicit public/guest/device/authenticated/staff/admin/marketing builders or internal builders. No-login builders (public, guest, device) must declare `returns:`; ESLint fails without it. Internal reexports in this model deliberately retain existing behavior. When adding an access builder, register its verified policy in the source inspector (`scripts/lib/convex-access.mjs`); unknown registration-looking factories fail explicitly. Public reason, staff capability and marketing permission declarations remain explicit; guest/device/per-record authorization is still required. Actions authenticate without a database context. HTTP uses the model's maintenance-aware `httpAction`.

The source guards resolve relative paths, directory imports, aliases, type imports, dynamic imports, `require`, renamed bindings, namespaces and reexports across `.ts`, `.tsx`, `.js` and `.mjs`. They scan the complete installed Convex entry-extension list; `.cjs`, `.mts`, `.cts` and `.jsx` backend entries fail explicitly until their inspection is supported. Folder names such as `testing` do not exempt deployed files from builder checks. Test infrastructure may compose private helpers, but cannot register endpoints. Prefer named static builder imports and `export const name = builder({ ... })`. Unsupported indirect builder bindings or computed module paths fail with guidance instead of disappearing from counts. The existing fixed-path locale JSON loader is the narrow exception. Type-only imports do not create runtime cycles. Model exports may expose a plain helper that shares a source file with an endpoint (the existing concierge turn); they must not forward the registered endpoint itself.

## Worked feature recipe: property notes

This example adds a bounded admin-only note list to **catalog**. It is documentation, not a shipped schema change. Follow the same sequence for a real feature.

1. Add the table to `convex/catalog/tables.ts`, using `defineTable` from `convex/server` and `v` from `convex/values`. Root schema already spreads `catalogTables`.

   ```ts
   propertyNotes: defineTable({
     propertyId: v.id('properties'),
     text: v.string(),
     createdAt: v.number(),
   }).index('by_propertyId', ['propertyId']),
   ```

   Keep one note per document. Add an appropriate index before adding a query. Assess existing data before making required-field changes; do not reset a populated deployment to make a feature pass.

2. Register actual implementations in `convex/catalog/propertyNotes.ts`. This uses the existing admin policy. A feature intended for desk roles must choose the relevant staff capability instead of widening admin access.

   ```ts
   import { v, ConvexError } from 'convex/values';
   import { adminMutation, adminQuery } from '../auth/model';

   export const list = adminQuery({
     args: { propertyId: v.id('properties') },
     handler: async (ctx, { propertyId }) =>
       ctx.db.query('propertyNotes')
         .withIndex('by_propertyId', q => q.eq('propertyId', propertyId))
         .order('desc').take(50),
   });

   export const add = adminMutation({
     args: { propertyId: v.id('properties'), text: v.string() },
     returns: v.id('propertyNotes'),
     handler: async (ctx, { propertyId, text }) => {
       const trimmed = text.trim();
       if (!trimmed || trimmed.length > 2000) {
         throw new ConvexError({ code: 'INVALID_NOTE', message: 'Enter a note of 1–2,000 characters.' });
       }
       if (!await ctx.db.get(propertyId)) {
         throw new ConvexError({ code: 'NOT_FOUND', message: 'Property not found.' });
       }
       return ctx.db.insert('propertyNotes', { propertyId, text: trimmed, createdAt: Date.now() });
     },
   });
   ```

   Add an explicit list return validator for its intended projection, especially if exposing data without login. Keep authorization and transaction logic in the registration until a plain helper earns a useful interface. If another domain needs note behavior, expose the actual plain helper through `catalog/model.ts`; do not import this registration or make a forwarding endpoint. Regenerate types against your explicitly selected isolated local backend, then add meaningful authorization, invalid-input, ordering and bounded-list tests using the real schema/harness.

3. Build `src/components/admin/properties/PropertyNotes.tsx` and place it in the existing property detail screen, or add a thin `src/start-app/routes/admin.property-notes.tsx` route that renders its view. Register navigation only if the feature needs a new destination. In the client view use generated references directly:

   ```tsx
   import { useState } from 'react';
   import { useMutation, useQuery } from 'convex/react';
   import { api } from 'convex/_generated/api';
   import type { Id } from 'convex/_generated/dataModel';

   export function PropertyNotes({ propertyId }: { propertyId: Id<'properties'> }) {
     const notes = useQuery(api.catalog.propertyNotes.list, { propertyId });
     const add = useMutation(api.catalog.propertyNotes.add);
     const [text, setText] = useState('');
     const [pending, setPending] = useState(false);
     const [error, setError] = useState('');
     async function submit(event: React.FormEvent<HTMLFormElement>) {
       event.preventDefault();
       setPending(true);
       setError('');
       try {
         await add({ propertyId, text });
         setText('');
       } catch {
         setError('Could not save this note. Try again.');
       } finally {
         setPending(false);
       }
     }
     return <form onSubmit={submit}>
       <label>Note<textarea value={text} onChange={event => setText(event.target.value)} /></label>
       <button disabled={pending}>Save note</button>
       {error && <p role="alert">{error}</p>}
       {notes === undefined ? <p>Loading notes…</p>
         : notes.length === 0 ? <p>No notes yet.</p>
         : <ul>{notes.map(note => <li key={note._id}>{note.text}</li>)}</ul>}
     </form>;
   }
   ```

   Use existing UI primitives, translations, capability UI and the admin error boundary for the complete product screen. Never synthesize notes on failure. Await writes at the operation boundary and present actionable errors. Effects can explicitly `void` an operation only when its failure handling and cancellation already live inside it; `void` itself does not catch rejection. `no-floating-promises` is checked by type-aware oxlint through `bun run lint:types`, including app/backend/tests/scripts; ESLint runs without a type program; `no-misused-promises` is not enabled.

4. Validate and capture evidence. Include desktop/mobile, loading/empty/error, keyboard/focus, pending and successful save states for a changed UI. For protected screens use the actual local Clerk session; component actors are separate focused test tools. Keep authenticated artifacts private.

## Tour room limits

A tour has at most 50 rooms: adding a room refuses beyond it. On reads, the catalog orders each villa's rooms by its saved `tourRoomIds`, then by creation order for unlisted rooms.

Room history retains the full before and after snapshots when they fit in a Convex document. Larger entries retain changed fields only. A changed value that still cannot fit is recorded with a bounded preview, its size and a SHA-256 fingerprint. Large room names use a shortened label in history discovery, including after deletion.

## Current validation commands

Use Bun 1.4.5 (see `.bun-version`), Node 22 and `VITEST_MAX_WORKERS=2` locally (CI defaults to four). Vitest caps this ceiling at available CPUs. Heavy commands enter the shared three-slot queue.

```sh
bun install --frozen-lockfile
bun check                   # full static gate
bun run check:fast              # TS 7 types, typed oxlint, cached untyped ESLint
bun run typecheck               # app/test/Convex TS 7 checks in parallel
bun run lint                    # untyped ESLint --max-warnings 0 + typed oxlint
bun run knip
bun run test:unit               # all four Vitest projects, queued
bun run test:pure               # pure/Node tests and pure backend leaves
bun run test:guards             # serial repository guards, 60-second default timeout
bun run test:dom <file-filter>   # DOM views, same real Convex harness
bun run test:convex <filter>     # edge-runtime backend suites
bun run test:e2e                # isolated local Convex, Start build, real Clerk E2E
```

GitHub runs the Start integration suite on its own fresh backend and checks the bundle produced by that build. In CI, E2E specs use one Playwright worker by default to stay within the shared Clerk sign-in quota. The allowlisted anonymous specs overlap on up to two additional workers and use seeded inventory or isolated browser and guest state. Playwright builds the component fixture pages with production React before starting Chromium. Vite Preview serves the same browser assets throughout the run, while the checkout fixture API uses the SSR loader for the test database. Component CI distributes source lines from each fixture across five runners and checks the selected Playwright case IDs before execution. The static job covers types, lint, knip, import cycles and secret scanning. Every PR push, draft or ready, runs every lane, a newer push cancels the older run, and the final `verify` job requires every lane to succeed. Marking a PR ready starts no new run. Pushes to `main` run only `static`. Semgrep scans `main` in `code-scanning.yml` without blocking PRs. Keep rule permutations in Vitest or the Convex harness. Use Playwright for behavior that depends on Chromium, such as focus, layout, touch, printing and multiple tabs. To capture the optional evidence images while running the booking, payment, returns or marketing-spend specs, set `CAPTURE_SCREENSHOTS=1`.

`bun run verify` holds one machine-wide heavy slot while running typechecks, zero-warning lint, all four test projects and the Start production build with the configured app variables. The full static gate runs once per verification. On Vercel, the wrapper checks the frontend and test projects, then Convex checks its own project during deployment. With no configuration it must fail clearly. `bun run test:e2e` provisions its own anonymous local Convex, seeds only that fresh backend and uses three dedicated Clerk test fields from CI or ignored mode-600 `.env.e2e.local`. Run-owned test users are removed afterward. It refuses production Clerk keys and disables outbound business providers. `bun run test:booking-ui` covers component/browser behavior. Heavy commands use `scripts/heavy.mjs` (three shared slots; nested calls reuse their slot). Keep this checkout’s heavy commands sequential and set `VITEST_MAX_WORKERS=2` locally; CI defaults to four workers and bypasses the machine queue.

`bun run dev` now owns one private persistent checkout-local anonymous Convex and Start lifetime; it requires mode-600 `.env.dev.local`, explicit Clerk test owners and no inherited deployment target, and seeds only an empty database. See the [local development and Preview runbook](docs/architecture/phase3f-operations.md) for command interfaces, focused Vitest projects and guarded deploy→seed→Preview ordering. Root owns actual key/environment settings, live Preview acceptance and Preview deletion.

No-login return validators live in the owning domain's `validators.ts`; reuse appropriate stored shapes while explicitly selecting public fields. Projection-only fields stay off admin browser responses; Web delivery/tool evidence remains on the event. Message writes update the conversation head through `patchSessionAfterMessages`; channel-event inserts/patches use the messaging projection writers. The existing `inboxState` is the canonical staff-work state, and every session creator (including evals and seeds) initializes its read heads. Cross-domain callers use `messaging/model.ts`. Staff-typed reviews are retired (W9): the catalog stores no reviews and the public villa pages show none. Appointment history writes one typed `recordChanges.appointmentAudit` payload.

The endpoint caller guard checks supported static call/reference wiring, following local reference aliases. It does not prove runtime reachability or that a caller branch executes. Dead strings, imports and reference declarations alone do not establish a caller.

Caller inspection recognizes named Convex hooks (including pagination and useQueries request objects), client/ctx calls, scheduler and cron arguments, HTTP route handlers and the existing eval CLI wrapper. Local aliases and literal API property paths are resolved within a file. This is syntactic wiring evidence: it does not perform cross-file data-flow, scope/type checking of same-named client methods, arbitrary wrapper inference or control-flow reachability. Manual operator exemptions carry a one-line reason in the guard's allowlist.
