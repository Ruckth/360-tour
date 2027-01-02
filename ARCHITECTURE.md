# Architecture and feature recipe

Read this before changing application code. ESLint (`architecture/ownership`, `architecture/raw-html-sink`, `architecture/raw-error-text`) and `tests/unit/architecture-guards.test.ts` enforce the rules below on the current source.

## Frontend entry

TanStack Start is the only frontend entry. It lives in `src/start-app`, with flat file routes in `src/start-app/routes`. Shared views live in `src/components`, import auth/intl/hydration directly from `@clerk/tanstack-react-start`, `use-intl`, and `@tanstack/react-router`, and import shared router/image infrastructure (`image`, `link`, `navigation`, `search`) through `@/platform`. The Start adapter caches raw anonymous villa data across locales. Fresh entries last 60 seconds, then can serve for an additional hour while a worker refreshes them. Guest and admin contract tests exercise redirects and access behavior.


Use Bun 1.4.5 with Node 22. Run `bun check` to type-check the app, tests and Convex, then run lint. Run `bun run test:e2e` to build and exercise Start with the local seeded backend and Clerk test identities, then run `bun run bench:routes` to check route JavaScript sizes against the resulting assets. The [Preview QA instructions](tests/e2e/preview-qa.md) cover the authenticated workflows.

`bun run dev`, `bun run build` and `bun run preview` serve Start, and `bun run verify` builds it. On Vercel, `vercel.json` selects the Other framework preset (`"framework": null`) so the Nitro Build Output API is used, and `bun run vercel-build` builds Start. Production always builds. A Preview builds only when its head commit message contains `[preview]` (`scripts/vercel-ignore-build.mjs`, the `ignoreCommand`), because each Preview deploys and seeds its own Convex backend and Vercel queues builds; to build a skipped Preview, redeploy it with "Use project's Ignore Build Step" unticked. The build takes the Convex URL from the verified deployment callback. `FRONTEND_ONLY_CONVEX_URL` builds only the frontend against an already deployed backend, with no Convex deploy or seed: production accepts only the production URL, Preview only a preview URL. Vercel runs the Nitro function on Bun 1.4.x by default. The protected Start Preview passed on Bun 1.4.4. Set `START_SSR_RUNTIME=node` on an individual build to use the Node 22 fallback. The public build keys are listed in `vite.start.config.ts`.

### Shared public pages

`src/start-app/shared-pages.ts` lists the public pages (home, villas, services, experiences, terms, privacy, find my trip, in every language) that Vercel's CDN may keep, so a visit doesn't wait for a server to start. Every other answer stays `private, no-store`. A page's loader sets `SHARED_ANSWER_HEADER` only after every read behind it succeeded; the wrapper in `server.ts` turns that into caching headers only for a 200 without a query or a new cookie. Keep a listed page's HTML free of anything from the visitor: query, cookie, sign-in state, today's date.

- A stored page skips the server, so the same file generates the edge rules that send a visitor to their language and drop ad parameters (`vite.start.config.ts`). `locale-memory.ts` saves the language in the browser. `tests/unit/shared-pages.test.ts` holds the edge rules to `siteRedirect`'s answers.
- The staff shell is stored too (every `/admin` path without a query). Clerk's server check is skipped for it, so its HTML is the same for everybody and the browser finds the session; redirects and 404s are not stored. Never read a cookie, header or sign-in state while rendering an `/admin` page on the server, and give no `/admin` route a loader that reads someone's data. A new deployment has its own CDN cache, so a stored shell never names files that are gone.
- The admin's words (`messages/commerce/en.json`) are a file beside its code (`admin-texts.ts`), asked for only by `routes/admin.tsx`. `AdminAccessGate` asks `myAccess` before Convex has confirmed sign-in and shows nothing from it until then.
- A sheet that is only sometimes opened loads with `lazySheet` (`components/admin/lazy-sheet.tsx`): call `preload` on hover, focus and touch, and draw it only while it is open.
- Back closes the top sheet or dialog (`platform/panel-history.ts`, through `components/ui/panel-root.tsx`): one browser step per open panel, which the router never hears of. Go back in code with `goBack()` from `platform/navigation`: `history.back()` would only take away a panel's step. While another document loads, steps wait: moving in history would cancel the load.
- A record with its own address on a page (`?booking=`, `?movementId=`) opens with a `<Link>` or `router.push` and closes with `closeAddressPanel(router, addressWithoutIt)` from `platform/address-panel`, for ×, Escape and Back alike. It goes back when the entry below is that same page, and replaces when the visitor came from elsewhere or by a link; so no Back is dead, also after a refresh. A one-time flag that opens a panel (`?new=1`) is dropped the same way. Never remember in the page whether it pushed, and never close with `router.replace` or `goBack()`.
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
| `convex/visits` | Customer visit page: visits and their steps, forms and answers, body maps, care notes, warnings, private files, consent and health results. Papers and customer companies stay in `convex/pos`. |
| `convex/notifications` | Messages to guests and staff: the owner's settings, which message is due when and on which app, one job per message and date, and what bookings keep for it. `model.ts` stays light (bookings imports it); the engine in `private/` uses the models of bookings, services and visits and starts only through `run.ts`, `staff.ts`, `settings.ts` and `admin.ts`. Email goes through the outbox of `convex/bookings`; an email that comes back (`/email/webhook`, also with inbound mail off) starts the next app. WhatsApp sends only texts Meta approved word for word (`private/whatsapp/texts.ts` is their one source; the owner asks for approval in `whatsapp.ts`), with a yes on the booking and no later row in `notificationStops`. LINE goes to people linked with a one-time code (`lineLinks`: staff in `private/staff/`, a guest for one stay in `private/line/`) or who booked in that chat; a push LINE took counts as sent. Who a staff message is for is read again before each send. “Your pay was sent” is not in the settings list: Pay › Month asks for it with a tick, it goes once that tick can no longer be undone, and it never names an amount. While `notificationSettings` says off, or has no row, the app sends today's emails. |
| `convex/settings` | Configuration, cashier rules, configuration and record history |

Each domain owns `tables.ts`, endpoint registrations and its ctx implementations. Other backend domains import **only `model.ts`**, including for types. A model is a small, named interface over actual plain implementations; private implementation files may compose useful internal seams. Do not add forwarding endpoints or a generic architecture framework. A model exports only what another domain uses (`tests/unit/model-exports.test.ts`; bookings, services and messaging are not held to it yet). Registrations belong to their domain, never a new root or `lib` file. Maintenance scripts/seed scenarios live under `convex/maintenance`; focused tests and harnesses may cross private seams intentionally. Production never imports tests.

An appointment reaches `in_service` or `completed` only through `changeAppointmentStatus` in `services/model`, which needs a `VisitGate`; `tests/unit/appointment-status-writes.test.ts` fails a new direct write. The other writes staff screens share (create, link customer, reschedule, before-service answers, stay check-in) are model functions too: the endpoint or caller checks permission first.

Where a massage fits has one answer, for a screen and for a save. `shared/beds` counts beds and `shared/places` chooses the therapist and the first place; `services/places.openPlaces` gives a screen the open starts of one to four people as ranges, so it can choose with the same functions the save uses. `bookTogether` and `moveTogether` save all or none and are repeated safely under one `key`: a row in `appointmentSaves` keeps what they did for an hour (ids, times, no names), and `undoTogether` puts it back for ten minutes, unless something newer sits there. They call the same checked steps as a single booking and a single move (`createDeskAppointment`, `checkMove`, `recordMove`); never check a place anywhere else.

`convex/schema.ts` assembles domain tables; `http.ts` assembles routes and the messaging ingress factory; `crons.ts` registers schedules. `auth.config.ts` and `convex.config.ts` configure the backend. Root declaration files supply types. The only current `convex/lib` infrastructure is `email`, `env`, `maintenance`, invocation-scoped `readBudget` and `streams` (the indexes `stream()` walks). Never import `convex/schema.ts` as a value in code that runs for people: it builds every table on each call, about 12 ms, for every function whose code reaches it. Take its type, and call `streams(ctx.db)` where convex-helpers wants a schema. Do not put new business ctx implementations there. A real new infrastructure need requires a deliberate, tested ownership decision, not broad directory exemptions.

`convex/shared` owns pure rules: money/rounding, fixed UTC+7 resort time, dates, phone, pricing, overlap, scheduling and time off. It receives data and returns results, with no server ctx, environment, network, registration builders, backend lib or browser implementation. Its runtime imports are shared leaves, `convex/values` validators and the existing pure `libphonenumber-js/min` parser. Generated data-model imports must be type-only. New external shared dependencies need an explicit purity review. Browser Date adapters and Intl presentation stay in `src`; database reads and side effects stay in the owning backend domain. Use `shared/pricing.calculateDirectQuote` for actual quote calculations and `shared/money` for integer **satang** and basis points. Do not duplicate financial policy in UI fixtures.

Browser code imports `convex/shared`, generated `api` references and generated data types, plus the Convex client SDK. Never import backend `model`, `private`, endpoint or `lib` code into `src`, even as types. Use `FunctionArgs`/`FunctionReturnType` and `Doc`/`Id` when needed. Backend code never imports `src`. Components call `useQuery`, `useMutation`, `useAction` or a real Convex client directly. Keep the mandatory Clerk provider, real empty/error states and existing per-record tokens; do not add optional clients, demo success or backend wrappers.

When a sign-in ends by itself the page and what was typed stay, and `SignedOutWindow` comes over them (`src/lib/react/held-session.tsx`): code that waits for a sign-in uses `useHeldAuth`, never Clerk's `useAuth`, and every Sign out button calls `releaseSession` first. While it is open the page is hidden from everyone (`data-signed-out` in `app.css`), so it can't be read, focused, selected or searched; the window comes back however it was closed, and Back and links stay (`UnsavedChangesBlocker`). If someone else signs in, the whole page reloads.

What failed is said in one place: `errorText(error, 'Could not save.')` (`src/shared/format/errors.ts`) shows a sentence the server wrote for people, else the fallback with a next step. When the answer got lost, what was asked may have been sent or paid already, so the next step is to check first; a fallback that says so itself ("Check the conversation before…") stays word for word. Never show `error.message` itself (`architecture/raw-error-text`). On the server, `refuse(code, sentence)` says who can help or what to do next.

A staff page people leave and come back to can read through `useKeptQuery`, `useKeptQueryStatus` or, for the first page of a list, `useKeptPaginatedQuery` (`src/shared/convex/kept-queries.tsx`): its last read stays subscribed for two minutes after the page closes, at most 40 in all, so returning shows current data without a loading state. Leave out reads that are large or change with every sale (low stock, margins, losses, stock totals). A report read once keeps its last answers with `useKeptAnswers`, and the page says from when they are. `AdminShell` owns all of it and drops it when the person, their rights or the branch change and at sign-out; for someone with their own list nothing is kept. What a menu link asks before its page opens is in `admin/early/ask-page.ts`, with exactly the arguments of the page: a page that changes its first question changes it there too (`tests/browser/ask-early.spec.ts`).

Only **`convex/auth/model.ts`** imports raw public builders. Endpoint files use its explicit public/guest/device/authenticated/staff/admin/marketing builders or internal builders. No-login builders (public, guest, device) must declare `returns:`; ESLint fails without it. Internal reexports in this model deliberately retain existing behavior. When adding an access builder, register its verified policy in the source inspector (`scripts/lib/convex-access.mjs`); unknown registration-looking factories fail explicitly. Public reason, staff capability and marketing permission declarations remain explicit; guest/device/per-record authorization is still required. Actions authenticate without a database context. HTTP uses the model's maintenance-aware `httpAction`.

The source guards resolve relative paths, directory imports, aliases, type imports, dynamic imports, `require`, renamed bindings, namespaces and reexports across `.ts`, `.tsx`, `.js` and `.mjs`. They scan the complete installed Convex entry-extension list; `.cjs`, `.mts`, `.cts` and `.jsx` backend entries fail explicitly until their inspection is supported. Folder names such as `testing` do not exempt deployed files from builder checks. Test infrastructure may compose private helpers, but cannot register endpoints. Prefer named static builder imports and `export const name = builder({ ... })`. Unsupported indirect builder bindings or computed module paths fail with guidance instead of disappearing from counts. The existing fixed-path locale JSON loader is the narrow exception. Type-only imports do not create runtime cycles. Model exports may expose a plain helper that shares a source file with an endpoint (the existing concierge turn); they must not forward the registered endpoint itself.

### What one staff member may do

A role is only the starting point (`roleDesk`); what an owner switches for one person in Team is stored in the same list as their customer switches (`staffGrants.customerAccess`, read with `readAccess`, written with `storeAccess`) and only where it differs from the role. Never add a role.

- `bookings`: hotel stays, check-in, blocked dates and the guest register. An endpoint asks for it with `adminQuery({ right: 'bookings' })`; `right: ['operations', 'bookings']` lets either in; `alsoNeeds` asks for a second right.
- `approve`: refunds, special prices, fixing a payment and deciding what others ask for. Call `requireApproval` in the handler where money goes back or a price is overridden, or a guest in the villa gives nights up for a lower price. At the till the cashier rules decide for anyone without it, also for a no-show fee and how a return is split.
- `noTill`: their own work only. They land on My services (`services/intake`), which shows first name, time, villa and service.
- Guests, stays and appointments are the resort's own: someone who works only at another branch, manager or cashier, with their own list or without, gets no guest's phone, email, notes or answers (`seesContacts`, `worksAtResort`, `CustomerStaff.atResort`). They still find a guest by the whole phone number and see its last 4 digits.
- `shared/staffPages` decides which page opens for whom, in the menu, the page guard and Ask AI. `tests/unit/staff-rights.test.ts` asks every server function as each kind of person, and `staff-pages.test.ts` every page; a changed line in their answer files is a change in who sees what.

### Stored report rows

Marketing's reports, Profitability and Staff pay › Month (missing seller) read rows made beforehand: `reportSales`, one for each day a bill, stay or visit counts on; `commissionGaps`, one for each paid line nobody earns on; `profitLines`, one for each dated change of what a visit or fee earned; and `customerSpaHistory`, one for each customer with what every day of their visits earned. The three money ledgers, saved receipts and papers stay the truth; the rows are only a faster way to read them and can be deleted and filled again at any time. What a sale is, which day it counts on and what came in is decided in `marketing/private/saleRows`, what a visit earned and at which recorded cost in `marketing/private/profitRows`, and nowhere else; the readers select by date and add up.

- What decides over many visits at once is never stored in their rows but looked up when the report is read (`marketing/private/profitFacts`): the cost of a service on a day, which can be entered later for past days; whom a customer was merged into by the last day; and whether staff pay is on. So no setting ever has to change thousands of rows.
- Every mutation builder in `auth/model` hands its handler a `db` that notes which bills, stays, visits and customers a write touched (`auth/private/reportSources`), and makes their rows once, at the end, in the same transaction. A writer does nothing for it and can't forget it, which is why a raw mutation builder is refused elsewhere.
- The tables and fields that matter are listed in `shared/reportSources`. The row maker reads records as `ReportDoc`, which has only those fields, so a new field it needs must join the list. Raise `REPORT_RULES`, or `PROFIT_RULES` for Profitability's rows, whenever the rules of a row change: those reports then say they are being prepared, the others keep their figures, and the next night fills them again.
- It runs nested, with room kept beside it, so it can never fail the write it belongs to. At most 3 sources are made there; more (imports, bulk edits, another villa for a stay) wait in `reportGaps` for a job right after. What can't be made stays there and the report names it. Keep the modules it loads few: each payment loads them again.
- `reportRows:check` compares every sale of the last 35 days, and 1,000 older ones in turn, each night. It is the only thing that sees a change made in the dashboard. A row it put right shows on the report for 30 days (`reportFixes`).
- `reportHistory*.test.ts` and `profitHistory*.test.ts` (random days through the real commands) and `reportLedger*.test.ts` (random records, and every watched and unwatched field changed) compare the new readers with those before them, kept in `testing/oldMarketingReport.test-support.ts` and `testing/oldProfitability.test-support.ts`. A failure prints its seed and step. In tests, `reportsOn` (`testing/reports.test-support.ts`) keeps the rows for what `t.run` writes by hand.

### Customer visit page

Off by default: `CUSTOMER_VISIT_ENABLED` is the master switch; `HEALTH_RECORDS_ENABLED` and `TAX_DOCUMENTS_ENABLED` also need it. Erasing a customer has its own switch, `CUSTOMER_ERASE_ENABLED`; off, one already begun can still be read and finished. What one person may do is their list of switches (`staffGrants.customerAccess`, `shared/customerPermissions`), never their role. Endpoints use `customerQuery`/`customerMutation` with a `permission` (`any` when each part of the answer has its own rule) and, for health and tax, a `feature`. That says nothing about which customer: every read or write about one customer also calls `requireCustomerSubject`, and about one visit `requireVisitSubject` (both `visits/model`). A stored row gives its own customer id; never trust one sent beside it. Visit rows keep the customer id they were written with, so read them over all of `customerIdSet`.

Customer endpoints from before the page use `deskCustomerQuery`/`deskCustomerMutation` (`capability` for people without a list, exactly as `staffQuery`; `permission` for people with one) and then `openCustomer`, `requireReach` or `withinReach` (`pos/model`), which do nothing without a list. A stored list means the same with the page on or off: off, it opens nothing and keeps closing what it closes. Team then says so (`listCloses`: "This list also closes the till and bookings") with one button that takes the list away (`setGrant` with `dropList`); nothing changes until an owner presses it. A list without `money` is Visit team: no desk capability at all. `auth/private/visitTeam` keeps the list, its villas and the link to a service person together through inviting, accepting and revoking, and never gives such a person Checkout unless the owner says so (`TILL_CHOICE`). `tests/unit/customer-permissions.test.ts` calls every public query and mutation with each switch alone: an endpoint that opens for a list goes in its table.

Rules a list brings to every other table that names a customer:

- No `money`: no sum anywhere, also in Marketing reports. Directory rows leave through one projection (`directoryRows`).
- Reach is `openAll`, or a visit today. A visit that started yesterday and is still in service keeps it, at most 12 hours after its start (`appointmentToday`). No reach: no contact and no detail. A bill keeps its name and total so it can be paid. Rows found from the side (bill, stay, visit, history) ask `reachReader`; what a bill may be opened for or linked to asks `requireSource`; who pays an open bill asks `requirePayerWithinReach`.
- A guest's phone, email and notes on a stay or visit need `book` **and** reach (`guestContact`, `reachesContact`). Names, dates and amounts of stays and visits don't.
- A stay opens its customer only when somebody vouches for it (`stayOpensCustomer`): staff made it or linked the customer, or it is paid, confirmed or checked in. An unpaid stay from the website or a chat is linked by what its guest typed. The stay itself still shows and can be billed (`reachReader().visit`), without anything of the profile (`customer`).
- Nobody brings a customer into reach themselves. A write that changes when a stay or visit is, or brings one back, asks `requireMoveWithinReach` with the row as it will be; one that changes who it is for asks `requireVisitReach`. Someone who isn't here is linked only by their whole phone or email (`exactCustomer`), and the answer never says that they were found. Two things stay possible: taking back one's own cancellation or no-show of today, read from the stored history, and, with `book`, confirming an online stay of today or moving a booking one made oneself, under the same exact-contact rule.
- A guest's answers when booking and before a service: `care` sees all, `treat` those with standard visibility, `forms` alone none (`opensQuestion`, `answersTo` in `services/model`). Read them only with `appointmentIntake`. An appointment has one row, in the shape it had before the visit page. While that page is on, whoever leaves an appointment takes their answers along into `setAsideIntakeAnswers` (`setAnswersAside`; one customer's own: `answeredBookings`) and the next is asked again; after a change made while it was off the answers count for nobody, and erasing the one who left empties them (`answersLeftBy`). They are asked at the start: a treatment that runs can always be finished. The calendar's save names the appointment revision it showed. What they asked for on their profile: `care` or `book`, dietary only `care` (`customerLens.wishes`).
- Erasing a customer (`visits/erasure`) looks first and changes nothing; the owner ticks lines; then only rows whose own main link is theirs, and ticked ones, change. Every text, file or free-form field is in `visits/private/erasure/rules.ts` or on the kept list (`tests/support/erasure-kept.ts`). A number or name on a row never makes it theirs.
- A customer with `erasingAt`, and every profile merged with theirs, is in no list, search, suggestion, preview or count, for anyone: `withoutErasing`. However many are being erased, it leaves them out and never refuses.
- "Today" is the resort's day by server time. A screen that lists or opens today's customers asks through `useForToday`, which sends the day (`seenOn`) so a new day is a new question and yesterday's answer goes away. Around the visit page, `WhileOpen` asks `visits/access:until` again when access ends, on a new day and on coming back. It hides everything until answered once the end it was last told has come, by the time counted since that was asked (`Date` and `performance`, whichever says so first) or when the clock was set back; before that the page stays shown while it asks. A no takes it away; nothing of this happens with `openAll`. The hotel's calendars, sheets and histories use `useForReach`: the same for someone with a list, and no change for anyone else.

`tests/unit/customer-leaks.test.ts` asks every public function about one customer, on a day they aren't here and on a day they are, as nine people, and compares what comes back with its tables. It reads again after every save that changes a date, a guest or a link. A function that returns a customer's name, contact, words or a sum needs a row there. One that can bring a customer onto today goes in `BRINGS`, after its guard. It prints the functions that answered without the customer, for a reader to judge.

`visits` may use `services`, `bookings` and `pos` through their models. Their models never import `visits/model`; their endpoint files may, for the gates. `appointments.status`, orders and the guest register own arrived, started, finished, paid and registered. A visit records only the page's own steps, and is made by its first write (`ensureVisit`), never by a query. Given to another person, day or service, the row is marked `supersededAt` and a new one begins, so a visit id never changes hands. Status commands use `visitGate` (calendar: `calendarGate`) and call `recordStart` after the change.

A write on a visit goes through `requireVisitWrite` and says what its page showed: the customer, the day and service (`bookingOf`) and, when it changes something, the revision; a form also names the newest answers seen (`seenAnswer`), an agreement the newest consent (`seen`). Anything newer refuses, so a late or repeated request changes nothing. A repeat (`operationOf`, `isRepeat`) is looked up after the permission and answers only the same person with the same content. A Yes that must be read is kept on the visit (`visits.unread`), written with the answer, and goes only when it is on record who read it (a start, or `confirmRead` while the treatment runs) or when someone who saw that very answer, and may read it, answers the form again; a form handed to the guest never clears one. `unreadAnswers` collects them from every record of the appointment that is about this person, merged profiles included, and the next write (`ensureVisit`) puts them on the record in use only. It is shown in that answer's own words (`visitFormAnswers.details`), not the shared warning's, which another visit may have changed. Every way to start asks the same `hardStop`; a finish waits for a Yes from before the start (`lateUnread`), never for one given while it runs. The calendar says only that something must be read.

A visit has one pressure and one scent, on its body map: what a form (`keepAnsweredChoices`) or the before-service questions (`keepBookingChoices`) answer anew replaces it, in the same write, and nothing firmer than a doctor's rule allows is saved from either.

Health records need `HEALTH_RECORDS_ENABLED` and the customer's current agreement: writes call `requireHealthConsent` and reads `healthOpen` (`visits/private/health`). Withdrawing is the one write that works with the switch off. Results, reviews and consent are only added to; a correction is a new row. The customer's `/results/$token` page reads `visits/resultPage`; host request logs must drop `/results/` paths before the switch goes on.

Papers stay in `pos`. Every payment, refund, correction and void writes a frozen `receiptSnapshots` row with the money (`pos/private/paperSnapshots`, in a nested mutation, so a failed copy is undone alone and never stops a payment), with every switch off too; a new way to take or give back money must do the same. What is missing goes to `paperGaps`, and `pos/paperJobs` makes it again every night; credit notes are made there right after their refund. A refund is done only while it has a live credit note on the live tax invoice, or a person said it needs none (`skipCredit`): a tax invoice made in place of another remakes its notes in the same action (`keepCreditNotes`), and a note someone cancelled waits on the owner's list. A paper is opened by the customer stored on it (one of nobody only with `openAll` and `money`, from its bill's receipt or that list), never by the customer its bill has now, and copies are linked by id, never by the text of a key. `taxDocuments` rows never change their content: a wrong one is replaced or cancelled. Numbers come only from `insertPaper` (`pos/private/taxPapers`), one series per tax ID, branch code, kind and year. What can be done with a paper now is one rule, `paperActions` (`shared/papers`), asked by the list and again by each write.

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

3. Build `src/components/admin/properties/PropertyNotes.tsx` and place it in the existing property detail screen, or add a thin `src/start-app/routes/admin.property-notes.tsx` route that renders its view. Register navigation only if the feature needs a new destination: one line in `convex/shared/staffPages.ts` (address, label, right, Ask AI's word), which the menu, the page guard, Ask AI and guides read, and its place in the menu in `admin-routes.ts`. `tests/unit/staff-pages.test.ts` holds who opens what; a new page adds its own lines there. In the client view use generated references directly:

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

## Guest chat and Ask AI

Both use one loop, `convex/concierge/loop.ts`: ask the model, run its calls, ask again. It keeps the time and tool limits, runs neighbouring look-ups together and gives every call one result, in order. What differs is in the rules each brings: guest chat (`turn.ts`: nothing without the guest's own yes, checked words only) and Ask AI (`staffAssistantLoop.ts`: one card per message, a question or a guide ends the turn). Their tools stay apart. `tests/unit/ai-loops.test.ts` holds every way a turn can end.

Ask AI's words show while they are written (`liveWords.ts`): at most five saves a second into one row per chat, apart from the messages, so a save re-runs one small query and not the chat. The row goes in the same write that stores the reply. Words before a look-up show; its arguments and the AI's reasoning never do. A guest sees an answer only after its checks, so guest chat does not stream.

A new Ask AI job:

1. Write it in the module that owns the work: `convex/<module>/private/aiTasks/<job>.ts`, with `defineStaffTask` from `concierge/aiTaskContract` (what the card shows, what Confirm runs, Undo). It calls that module's own code. An endpoint only the job needs goes in `convex/<module>/aiTasks.ts`.
2. Write its form in `src/components/admin/ask-ai/forms/` and its words under `assistant.taskInfo` in `messages/commerce`.
3. List it: one line in `convex/<module>/aiTasks.ts` and one in `forms/task-forms.ts` (form and icon). A module's first job also adds its list to `convex/aiTasks.ts`.

The AI's tools, the prepare request, the menu and the card follow from the list. A test names a job without a form or words.

## How-to guides

A guide teaches one job on the app's own screens. One script (`convex/shared/guides/<job>.ts`, plain data) is played by the pointer, practised by the reader, printed, photographed and checked in CI. It plays in a locked frame (`src/guides/stage`, built by `scripts/guide-stage.ts` into `public/guide-stage/`): `<iframe sandbox="allow-scripts allow-forms">` with a stand-in router, login and Convex client, so it has no origin, no storage and no way to a server. The page around it (`src/components/admin/how-to`) loads only when somebody presses How to, or Ask AI shows a guide; no admin page may import a guide.

To add one:

1. `src/guides/scenes/<screen>.tsx`: the real page over sample data in memory. Tie every answer to its function with `answer(api.…)(() => …)` and every save with `write(api.…)(args => …)`: a save changes the scene's own data, so the proof on the screen comes from what was saved. Name every page the guide passes through in `pages`. Add it to `src/guides/scenes/index.ts`, with the message files its screen reads (`texts`; a screen with fixed English names none). Sample data comes from the one invented resort in `src/guides/sample/resort.ts`; add a builder there when a scene needs something new. Never use a real person, guest or supplier, and set every field a screen would otherwise fill from the app's own defaults.
2. `convex/shared/guides/list.ts`: the guide's ID, its page (an address from `shared/staffPages`) and its title. An ID is for good.
3. `convex/shared/guides/<id in camel case>.ts` (`stock.write_off` is `stockWriteOff.ts`): at most five steps, in English and Thai, few and easy words, and `use`, at most 70 characters of English that say what it is for. Find controls by role and name as a screen reader does. Where the screen is translated, name the message key; where it has fixed English, the exact words. The admin is in English today, so Thai sentences carry the English button names: write {1}, {2} or {end}, never the name itself. `expect` is what the app shows once the step really worked. Never write down the way there: it comes from the menu (`src/guides/where.ts`). Add it to `convex/shared/guides/index.ts`.
4. `bunx playwright test -c playwright.guides.config.ts -g "<id>"` while writing, `bun run test:guides` at the end. It plays every guide in every language, size and path, then does each by hand in practice mode. `GUIDES_BROWSERS=all` adds Firefox and Safari's engine.
5. `bun run guides:pictures` takes the step pictures used by Share and print. Look at them, then commit them with the guide. Pictures that look the same keep their file.
6. A page shows its guides with `<HowTo page="<its address>" />`; Stock and Settings already do. One guide opens at once, more open a short list of names first.

What keeps a guide quick, all of it by the build (`scripts/guide-stage.ts`), so a new guide needs nothing more: a first pass lists the files the frame really uses, and only their styles and texts go in; `index.html` lists what each guide needs, and the page names the guide after `#`, so all files are fetched together; large parts the first screen does not need (`LATER`) come after it. "What most guides share", fetched before one is picked, is worked out per part of the app. `warmFrame` fetches the files while Ask AI thinks, on the guide list and under a mouse on How to, never on a finger's press, where it would hold up the words. A phone sees the step's picture first. Earlier steps are done out of sight by moving the frame's own clocks on (`skipAhead`), never by waiting. `guides.spec.ts` fails when a guide's code passes 290 KB or a file is found late.

A badly written guide stops the frame's build with every fault named (`shared/guides/check.ts`: the list, the page, the sample screen, five steps at most, both languages, the message keys and {1} slots). `tests/unit/how-to-guides.test.ts` runs the same check, holds that every Stock page has a guide and that no page carries a guide's script before How to is pressed; a page carries only `list.ts`. On a pull request CI's `guides` job plays the guides whose script, sample screen or screen files changed (the sheets it opens too) and one of each part of the app, and every guide when the player, frame, build, sample resort or menu changed (`tests/guides/changed.ts`); the nightly run plays all, and once more in Firefox and Safari's engine (`guides-browsers`, in Playwright's own image). When a screen changes on purpose, the failing step names the control it could not find: update that one line, or the sentence if the job itself changed. Then take the pictures again (step 5): nothing tells you when they are old, and only what changed gets a new file. `HOW_TO_GUIDES=off` hides all of it.

Ask AI shows guides with one tool, `show_how_to` (`convex/concierge/staffTasks/tools.ts`), offered while guides are on. It is made from `GUIDES`, so a new guide needs nothing more: one line with its ID, page and `use`, about 25 tokens of the cached part of every message. The AI itself picks the guide from those lines; finding it in code by the words of a topic showed wrong guides in the eval, which asks for every guide and for jobs that have none (`eval:staff-assistant how-to`). Which guides and pages a person is offered, and the word the AI picks a page with, come from the list of staff pages (`convex/shared/staffPages.ts`). The AI writes one sentence; the app writes the way there and the link. What was shown is saved on the message (`howTo`), so never reuse an ID. A job with no guide is counted in `howToMissing` by topic, without names or the question, and the owner reads the list under How to.

## Which AI answers

The turn loops ask through one interface, `Ai.request(messages, tools, options)` from `aiFor(ctx, 'guest' | 'staff')` (`convex/concierge/ai.ts`). The loops, the checks, the jobs and the screens know no provider. `convex/settings/aiProviders.ts` reads from the settings who answers: Anthropic, OpenAI and OpenRouter stand side by side, each with its own key, and each use names its own model (`AI_GUEST_MODEL`, `AI_STAFF_MODEL`) as `<provider>:<model>`. A use whose model nobody can answer is off; `aiOverview` says why, for Settings and the setup checklist. A turn stays with one provider from start to end. Within it, messages are only ever added, never changed, and the tools stay the same (`noTools` for the last call): a provider refuses its own reasoning back after an earlier part changed, and all of them cache by prefix. Text that changes per day or guest comes after the mark in each prompt (`CONVERSATION_MARK`, `TODAY_MARK`).

One small file per way of asking: `claude.ts` (Anthropic's SDK), `openai.ts` (the Responses API), `chatCompletions.ts` (OpenRouter and any service that copies it). `aiCall.ts` holds what they share: the time limit, one second try, the words shown while they come, and a log line that never repeats a provider's words. `tests/unit/ai-adapters.test.ts` holds the same rules against each. One more OpenAI-style service is one line in `PROVIDERS`, its name in the privacy text (a test asks for it) and its key in the environment.

A guest sees an answer only after its checks (`turn.ts`). One that sounds as if something was booked, paid or cancelled goes back to the AI once, to be written again without tools inside the same time limit; if the second one fails too, a person takes over. The check reads words, so it also stops honest prices and policies: keep it strict and let the second answer deal with those. The logs name the check (`rewritten`, `refused`), never the words.

Claude's SDK is loaded only by `claude.ts`, an internal action the turn calls, because a Convex function loads every file its code can reach. `tests/unit/claude-sdk-scope.test.ts` keeps it so. Costs come from `aiPrices.ts`, the one price table, or from OpenRouter's own figure, into the turn logs and both evals.

## Tour room limits

A tour has at most 50 rooms: adding a room refuses beyond it. On reads, the catalog orders each villa's rooms by its saved `tourRoomIds`, then by creation order for unlisted rooms.

Room history retains the full before and after snapshots when they fit in a Convex document. Larger entries retain changed fields only. A changed value that still cannot fit is recorded with a bounded preview, its size and a SHA-256 fingerprint. Large room names use a shortened label in history discovery, including after deletion.

## Current validation commands

Use Bun 1.4.5 (see `.bun-version`), Node 22 and `VITEST_MAX_WORKERS=2` locally (CI defaults to four). Vitest caps this ceiling at available CPUs. Heavy commands enter the shared three-slot queue.

```sh
bun install --frozen-lockfile
bun check                   # full static gate
bun run check:fast              # since the last green run: TS 7 types, both linters on changed files, nearest tests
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

GitHub runs the Start integration suite on its own fresh backend and checks the bundle produced by that build. In CI, E2E specs use one Playwright worker by default to stay within the shared Clerk sign-in quota. The allowlisted anonymous specs overlap on up to two additional workers and use seeded inventory or isolated browser and guest state. Playwright builds the component fixture pages with production React before starting Chromium. Vite Preview serves the same browser assets throughout the run, while the checkout fixture API uses the SSR loader for the test database. Component CI distributes source lines from each fixture across eight runners and checks the selected Playwright case IDs before execution. The `static` job covers types, oxlint, the layout suppression limit, dependency audits and secret scanning; the `lint` job runs ESLint, knip and the import cycle check. The `guides` job plays every how-to guide. Unit and component shards are split by the measured seconds in `.github/scripts/test-seconds.json`. Each nightly run uploads new ones; when shards drift apart, run `node .github/scripts/refresh-test-seconds.mjs` and commit the file. Every PR push, draft or ready, runs every lane, a newer push cancels the older run, and the final `verify` job requires every lane to succeed. The ruleset on `main` requires `verify`, so a PR with a failed, cancelled or missing lane cannot merge. Marking a PR ready starts no new run. Pushes to `main` run only `static` and `lint`. Every night at 02:17 Bangkok the full set runs on `main`: it catches new security advisories, plays the guides in every browser, saves the Convex backend cache that PRs restore, and keeps one tracking issue open while it fails. Every Monday `dates-weekly.yml` runs the Vitest projects with the clock 31 and 62 days ahead, and opens an issue when a date written into a test is about to fail. It does not cover the browser tests (component, guide and E2E): keep fixed dates out of those, or set the page's clock. Semgrep scans `main` in `code-scanning.yml` without blocking PRs. Keep rule permutations in Vitest or the Convex harness. Use Playwright for behavior that depends on Chromium, such as focus, layout, touch, printing and multiple tabs. To capture the optional evidence images while running the booking, payment, returns or marketing-spend specs, set `CAPTURE_SCREENSHOTS=1`.

`bun run verify` holds one machine-wide heavy slot while running typechecks, zero-warning lint, all four test projects, the Start production build with the configured app variables and the page-size budgets. The full static gate runs once per verification. On Vercel, the wrapper checks the frontend and test projects, then Convex checks its own project during deployment. With no configuration it must fail clearly. `bun run test:e2e` provisions its own anonymous local Convex, seeds only that fresh backend and uses three dedicated Clerk test fields from CI or ignored mode-600 `.env.e2e.local`. Run-owned test users are removed afterward. It refuses production Clerk keys and disables outbound business providers. `bun run test:booking-ui` covers component/browser behavior. Heavy commands use `scripts/heavy.mjs` (three shared slots; nested calls reuse their slot). Keep this checkout’s heavy commands sequential and set `VITEST_MAX_WORKERS=2` locally; CI defaults to four workers and bypasses the machine queue.

`bun run dev` now owns one private persistent checkout-local anonymous Convex and Start lifetime; it requires mode-600 `.env.dev.local`, explicit Clerk test owners and no inherited deployment target, and seeds only an empty database. See the [local development and Preview runbook](docs/architecture/phase3f-operations.md) for command interfaces, focused Vitest projects and guarded deploy→seed→Preview ordering. Root owns actual key/environment settings, live Preview acceptance and Preview deletion.

No-login return validators live in the owning domain's `validators.ts`; reuse appropriate stored shapes while explicitly selecting public fields. Projection-only fields stay off admin browser responses; Web delivery/tool evidence remains on the event. Message writes update the conversation head through `patchSessionAfterMessages`; channel-event inserts/patches use the messaging projection writers. The existing `inboxState` is the canonical staff-work state, and every session creator (including evals and seeds) initializes its read heads. Cross-domain callers use `messaging/model.ts`. Staff-typed reviews are retired (W9): the catalog stores no reviews and the public villa pages show none. Appointment history writes one typed `recordChanges.appointmentAudit` payload.

The endpoint caller guard checks supported static call/reference wiring, following local reference aliases. It does not prove runtime reachability or that a caller branch executes. Dead strings, imports and reference declarations alone do not establish a caller.

Caller inspection recognizes named Convex hooks (including pagination and useQueries request objects), client/ctx calls, scheduler and cron arguments, HTTP route handlers and the existing eval CLI wrapper. Local aliases and literal API property paths are resolved within a file. This is syntactic wiring evidence: it does not perform cross-file data-flow, scope/type checking of same-named client methods, arbitrary wrapper inference or control-flow reachability. Manual operator exemptions carry a one-line reason in the guard's allowlist.
