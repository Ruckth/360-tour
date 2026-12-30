# Production Deployment

This project deploys as a TanStack Start app (Nitro Build Output API) on Vercel with Convex for backend data and functions. Clerk configuration is required by the app and protects the admin area, AI chat uses Convex environment variables, and live checkout uses Stripe when the Convex payment secrets are configured. Missing backend/auth configuration fails clearly.

## Current Production Shape

- Public resort pages, localized routes, villa detail pages, room galleries, pricing, and 360 tour entry points.
- Booking funnel with Convex-backed live inventory when production Convex is configured and seeded.
- Live Convex bookings start pending. Stripe Checkout creates a hosted payment session; only the signed Stripe webhook confirms a paid booking. Unpaid requests expire after 24 hours.
- Concierge chat uses Convex. If AI env vars are present, responses come from the AI provider they name; otherwise the app falls back to static localized replies.
- Admin chat dashboard uses Clerk plus Convex JWT validation and staff grants.

## First checkout

For a new resort, before granting the first owner, call the internal `maintenance/seed:seedAll` mutation on the selected empty deployment with `scenario: "new-resort"` and `primaryBranch: { name, slug, issuer: { legalName, taxId, branchCode, address } }`. Use the receipt issuer’s actual details. The transaction creates the active primary branch. A browser becomes a till the first time it opens Checkout. The proprietor can then enable the desired sale types in Checkout rules.

Checkout has one way to take payment (`paymentAttempts`). A deployment that ran the version with a payment mode keeps three unread fields on its `commerceSettings` row (`paymentsMode`, `cutover`, `cutoverStartedAt`) and on its tills (`paymentRollout.acknowledged`, `paymentRollout.panels`); the schema still accepts them. Before deploying over such a version:

1. The stored mode must be `attempts`, and no pay panel of the older way may be open: `directPaymentPanels` has no rows and no order holds `directPanel`. The schema has neither any more. A deployment is refused, with nothing changed, while an order still holds `directPanel`; a leftover `directPaymentPanels` row is only never read again, so finish or release it in the old version first.
2. Deploy while no till is taking a payment. A Checkout page opened before the deployment asks for a reload; a payment it had already started can still be recorded.
3. Once you are sure you will not go back, run `bun run convex run maintenance/paymentRollout:clear` on that deployment. It answers how many rows it cleared. While `next` is not null, run it again with that value (`'{"cursor":"<next>"}'`). Another full run answers `{"settings":0,"tills":0,"next":null}`. Until you run it, the previous version can be deployed again; afterwards it can't, because it needs the stored mode. The three fields can then leave the schema.

## Importing stock SKUs

Stock uses a trimmed, Unicode-normalized, case-insensitive SKU for lookup and uniqueness. Before opening an imported catalog, run the internal `commerce/stock:backfillVariantSearch` mutation with `{"paginationOpts":{"numItems":50,"cursor":null}}`. Continue from each returned cursor until `isDone` is true. A second pass should report zero updates. The backfill preserves business revisions. While more than 50 imported SKUs lack search keys, Stock asks staff to finish initialization before searching or assigning SKUs.

If a batch reports duplicate SKUs, inspect both reported variants. Choose which variant keeps the code. Read the other variant’s exact stored SKU and its parent product’s current revision. Run the internal `commerce/stock:clearConflictingSku` mutation on the same deployment with `{variantId, keepVariantId, expectedSku, expectedProductRevision}`, where `variantId` identifies the variant to clear. The command checks the collision, records the cleared SKU in catalog history and increments the edited variant and product revisions. It also works for archived products and imports with more than 50 variants. Retry the failed batch from the same cursor. If the command reports stale data, inspect both variants and the product again before retrying.

## Backfilling retail margins

Stock › Valuation › Margins reads a monthly rollup that a one-time backfill fills from past receipts. On a deployment where valuation was started before margins shipped, run the internal `commerce/stockMargins:backfill` mutation once after the deploy with `{"restart":true}`. It schedules its own next page until every paid and voided receipt has been read; running it again recomputes the same totals. Until it finishes, Margins says earlier sales are still being added. If a run fails, Margins shows that adding past sales has stopped and the owner can resume it from that page. Where valuation has not been started yet, nothing needs to be run: the backfill starts by itself when valuing existing stock finishes.

## Marking orders that came back

Orders › Returned starts at the orders marked as returned or refunded. Orders from before the mark have none, so after the deploy that added it run the internal `pos/returnedOrders:backfill` mutation once with `{}`. It goes through every order in batches, schedules its own next batch and only adds marks, so it is safe while people work and safe to run again. Until it has finished, Returned reads the orders as before and shows the same rows.

## Marking low stock

Stock › Low stock and Today's low-stock number read the reorder points marked low. Points saved before the mark have none, so after the deploy that added it run the internal `commerce/stockLowMarks:backfill` mutation once with `{}`. It goes through every reorder point in batches, schedules its own next batch and is safe while people work and safe to run again. A branch keeps checking every point, as before, until all of its points are marked. A Low stock list that is open at that moment starts again from its first page.

## Filling the report rows

Marketing's reports, Profitability and Staff pay › Month read stored rows made from the bills, stays and visits. After the deploy that adds some of them, or one that raises `REPORT_RULES` or `PROFIT_RULES`, run once:

```bash
bun run convex run --prod marketing/reportRows:fill '{}'
```

It goes through everything in batches of 25, schedules its own next batch, and is safe while people work and safe to run again (about a minute for 4,000 receipts on a local backend). Until it has finished, the reports whose rows it adds or changes say their figures are being prepared and show none; the others go on as before. If nobody runs it, the nightly check starts it by itself. When it is done, `reportState` has `filledAt`; a sale it could not make is a row with `failed` in `reportGaps` and is named on the report.

## Imported staff names

New invitation claims capture the staff member’s display name. Signing in to the desk also refreshes a claimed grant from the verified Clerk identity when its name differs. Stock can still find a grant by email when it has no name.

## Vercel Project Settings

Use these settings in the Vercel project:

| Setting | Value |
| --- | --- |
| Framework preset | Overridden to Other by `vercel.json` (`"framework": null`); leave the project setting unchanged |
| Install command | `npx --yes bun@1.4.5 install --frozen-lockfile` |
| Build command | `npx --yes bun@1.4.5 run vercel-build` |
| Output directory | Leave unset |

The Vercel commands bootstrap the pinned Bun binary for install and build. The shipping frontend uses TanStack Start and the Nitro Build Output API on Vercel-managed Bun 1.4.x. A build with `START_SSR_RUNTIME=node` runs on Node 22. `bun run vercel-build` first runs `typecheck:app` and `typecheck:tests`. When the build also deploys Convex, the CLI checks the functions before pushing them. Preview claims/reuses the project-scoped branch backend, captures its URL without building, deploys Convex, verifies the authorized branch target, seeds only an empty database, then builds TanStack Start with that URL. A populated Preview is retained on every push/rebuild. Production runs `convex deploy --cmd 'bun run build'` with an explicit production-key guard and never seeds. For a staged rollout, `FRONTEND_ONLY_CONVEX_URL` builds only the frontend against the already deployed backend and skips `convex deploy`; production accepts only `https://wary-toad-189.convex.cloud`.

Ordering matters: `convex deploy` runs `--cmd` **before** its backend push and `--preview-run` afterward, so a Preview build that ran the frontend build in `--cmd` would cache an empty catalog. The Preview path therefore only captures the URL in `--cmd`, seeds after the push and builds last. Root owns Preview key/default configuration and actual live acceptance.

Branch Previews count against the Convex team's 40-deployment quota, and Convex only removes them about 5 days after the last deploy. The `Convex preview cleanup` workflow (`.github/workflows/convex-preview-cleanup.yml`, `scripts/convex-preview-cleanup.mjs`) deletes a branch's Preview when a push to `main` merges its same-repository PR, or when the branch is deleted. A daily sweep also deletes the Previews of branches whose PR closed in the last 6 days, merged or not, while the branch still points at that PR's head. It also deletes the Previews of branches with no open PR whose last commit is 2 to 6 days old, unless the Preview was created or deployed in the last 48 hours. Branches with an open same-repository PR, `main` and other protected names are never touched. Before each deletion, the workflow first re-reads the branch on GitHub and keeps the Preview if the branch has new commits, was recreated, or has a new open PR. It then checks, right before deleting, that the deployment is a `preview` of project `1942094` and not a protected deployment. A run deletes at most 30 Previews, and a Preview that is already gone counts as success, so overlapping runs are safe. A deleted Preview is recreated and re-seeded on the branch's next push that builds one (`[preview]` in the head commit message). One-time setup: create the GitHub environment `convex-preview-cleanup`, limit its deployment branches to `main`, and store a separate Convex Preview Deploy Key named `github-cleanup` there as the secret `CONVEX_PREVIEW_CLEANUP_KEY`. If a Preview build fails with `DeploymentQuotaReached`, run `gh workflow run convex-preview-cleanup.yml -f dry_run=false` (a manual run always sweeps and is a dry run by default), then Redeploy the Preview.

## Environment Variables

Verify every variable in the actual Vercel and Convex deployments before launch. This repository does not contain production secret values.

### Vercel Environment Variables

Set these in Vercel Production and Preview. Social ingress signatures and verification tokens are configured in Convex. The website config-status screen still reports website-side presence flags; those flags do not prove Convex ingress or provider readiness.

| Name | Required | Notes |
| --- | --- | --- |
| `CONVEX_DEPLOY_KEY` | Yes | Required by `bun run vercel-build`. Use the correct Convex deploy key for each Vercel environment. |
| `MESSAGING_IMAGE_SECRET` | For social card images | Dedicated image-conversion signing key, shared with Convex. It does not authenticate webhook functions. |
| `NEXT_PUBLIC_CONVEX_URL` | Yes | Injected by `convex deploy`; use an actual deployment URL. |
| `NEXT_PUBLIC_CONVEX_SITE_URL` | Optional | Convex HTTP origin for the OTA export URL shown in admin. If omitted, the app derives it from `NEXT_PUBLIC_CONVEX_URL`. |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Yes | Required Clerk UI/provider configuration for the application. |
| `LINE_CHANNEL_SECRET` | Website config-status mirror only | LINE Developers Console -> Messaging API channel -> Basic settings -> Channel secret (single-channel config). |
| `LINE_CHANNEL_ACCESS_TOKEN` | Website config-status mirror only | LINE Developers Console -> Messaging API channel -> Messaging API -> Channel access token (single-channel config). |
| `LINE_CHANNEL_DESTINATION` | No longer read by Vercel | Staff replies send from Convex; keep it in Convex only. Delete it from Vercel once the Convex staff-reply release is live. |
| `LINE_CHANNEL_ACCESS_TOKENS` | No longer read by Vercel | Staff replies send from Convex; keep it in Convex only. Delete it from Vercel once the Convex staff-reply release is live. |
| `FACEBOOK_ACCESS_TOKEN` | Website config-status mirror only | Meta Developers -> Messenger API settings -> Generate access tokens -> Page access token (single-Page config). |
| `FACEBOOK_PAGE_ID` | No longer read by Vercel | Staff replies send from Convex; keep it in Convex only. Delete it from Vercel once the Convex staff-reply release is live. |
| `FACEBOOK_ACCESS_TOKENS` | No longer read by Vercel | Staff replies send from Convex; keep it in Convex only. Delete it from Vercel once the Convex staff-reply release is live. |
| `FACEBOOK_VERIFY_TOKEN` | Website config-status mirror only | Custom secret you create; must exactly match the Meta webhook Verify token field. |
| `FACEBOOK_APP_SECRET` or `META_APP_SECRET` | Website config-status mirror only | Meta app secret used to verify the `X-Hub-Signature-256` header. |
| `FACEBOOK_GRAPH_API_VERSION` | No longer read by Vercel | Staff replies send from Convex; keep it in Convex only. Delete it from Vercel once the Convex staff-reply release is live. |
| `WHATSAPP_ACCESS_TOKEN` | Website config-status mirror only | Meta WhatsApp Cloud API token (single-number or shared System User config). |
| `WHATSAPP_PHONE_NUMBER_ID` | No longer read by Vercel | Staff replies send from Convex; keep it in Convex only. Delete it from Vercel once the Convex staff-reply release is live. |
| `WHATSAPP_ACCESS_TOKENS` | No longer read by Vercel | Staff replies send from Convex; keep it in Convex only. Delete it from Vercel once the Convex staff-reply release is live. |
| `WHATSAPP_VERIFY_TOKEN` | Website config-status mirror only | Custom token matching the Meta webhook subscription. |
| `INSTAGRAM_ACCESS_TOKEN` | Website config-status mirror only | Instagram Messaging API access token with permission to send messages (single-account config). |
| `INSTAGRAM_ACCOUNT_ID` | No longer read by Vercel | Staff replies send from Convex; keep it in Convex only. Delete it from Vercel once the Convex staff-reply release is live. |
| `INSTAGRAM_ACCESS_TOKENS` | No longer read by Vercel | Staff replies send from Convex; keep it in Convex only. Delete it from Vercel once the Convex staff-reply release is live. |
| `INSTAGRAM_VERIFY_TOKEN` | Website config-status mirror only | Custom secret you create; must exactly match the Meta webhook Verify token field. |
| `INSTAGRAM_APP_SECRET` or `META_APP_SECRET` | Website config-status mirror only | Meta app secret used to verify the `X-Hub-Signature-256` header. |
| `INSTAGRAM_GRAPH_API_VERSION` | No longer read by Vercel | Staff replies send from Convex; keep it in Convex only. Delete it from Vercel once the Convex staff-reply release is live. |
| `INSTAGRAM_APP_ID` | No for v1 webhook handling | Configured for Meta app reference; not used by the webhook route yet. |

| `WHATSAPP_APP_SECRET` or `META_APP_SECRET` | Website config-status mirror only | Meta app secret used to verify the `X-Hub-Signature-256` header. |
| `SITE_URL` | Yes | Canonical public origin, for example `https://tour.helpgueststay.com`; used for links, sitemap, and metadata. |
| `NEXT_PUBLIC_POSTHOG_KEY` | Optional | Enables consent-based page view analytics. Configure `NEXT_PUBLIC_POSTHOG_HOST` for the project's region. |
| `SENTRY_DSN` and `NEXT_PUBLIC_SENTRY_DSN` | Optional | Enable server and browser error reporting. |

### Convex Environment Variables

Set these in the Convex production deployment:

| Name | Required | Notes |
| --- | --- | --- |
| `CLERK_JWT_ISSUER_DOMAIN` | Yes for admin | Required for Convex to validate Clerk tokens. |
| `MESSAGING_IMAGE_SECRET` | For social card images | Match the Vercel image-conversion signing key. No public event mutation accepts a shared secret. |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY` | One per provider you use | The key of each AI provider, side by side. Which one answers is chosen by `AI_GUEST_MODEL` and `AI_STAFF_MODEL`. Opus needs an Anthropic account with 30-day data retention. |
| `AI_GUEST_MODEL` | Recommended | The model for all guest chat, as `<provider>:<model>`: `anthropic:claude-haiku-5-5`, `openai:gpt-6-luna` or `openrouter:<vendor>/<model>`. A bare `claude-…` means Anthropic. If the provider is unknown or its key is missing, guest chat has no AI and Settings > AI assistant says which key. |
| `AI_STAFF_MODEL` | Recommended | The same for the Ask AI chat. Re-run the eval after changing it. Without any model setting both uses run on `openai/gpt-6-luna` through OpenRouter. |
| `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, `OPENROUTER_BASE_URL` | Optional | Another address for that provider, for example `https://eu.api.openai.com/v1`. |
| `AI_SIMPLE_MODEL`, `AI_COMPLEX_MODEL` | Optional | Two models for guest chat instead of one, while `AI_GUEST_MODEL` is unset: planning questions go to `AI_COMPLEX_MODEL`, all others to `AI_SIMPLE_MODEL`. `AI_SIMPLE_MODEL` also answers Ask AI while `AI_STAFF_MODEL` is unset. |
| `AI_API_KEY`, `AI_API_BASE_URL` | Older names | One key for the OpenAI-style provider of that address (none means OpenRouter). It counts for that provider, and for a model named without one, until the provider has its own key; the address goes with this key only. Once both are gone, a model named without a provider belongs to OpenAI, or to OpenRouter when it is `maker/model`. |
| `ASK_AI_ENABLED` | Optional (default off) | Turns on the Ask AI chat on the admin Ask AI page (`/admin/ask-ai`). Only `1` turns it on; unset or any other value keeps it off, which hides the chat box and refuses chat turns on the server. The Tasks menu and its cards work either way. Switching it off mid-turn stops new AI cards and further model calls at once; cards the AI already prepared stay confirmable by their owner until they expire (10 minutes at most), by design. Turn it on only after the eval passes against the model you will use (`bun run eval:staff-assistant` on a local backend, `--help` lists its options). `AI_STAFF_MODEL` names its AI. |
| `RESEND_API_KEY` | Yes for booking and alert email | Resend API key; verify the sending domain before launch. |
| `EMAIL_FROM` | Yes for booking and alert email | Sender address at a verified Resend domain, for example `Auralis Cove <bookings@your-domain.com>`. |
| `STRIPE_SECRET_KEY` | Yes for live payments | Stripe secret API key; keep in Convex, never in a public variable. |
| `STRIPE_WEBHOOK_SECRET` | Yes for live payments | Signing secret for the Convex webhook endpoint. |
| `SITE_URL` | Yes for live payments and staff alerts | Canonical public site origin for Stripe return URLs and admin chat links. |
| `OWNER_NOTIFICATION_EMAIL` | Yes for owner email | Recipient for booking confirmations and guest handoff alerts. |
| `STAFF_LINE_USER_ID` | Optional | Staff LINE user ID for guest handoff alerts; also set `LINE_CHANNEL_ACCESS_TOKEN` (or `LINE_CHANNEL_ACCESS_TOKENS` with `LINE_CHANNEL_DESTINATION`) in Convex to enable delivery. |
| `LINE_CHANNEL_ACCESS_TOKEN` | If using single-channel LINE | Messaging API token used for AI replies, loading/profile/quota and `STAFF_LINE_USER_ID` alerts in single-channel mode. |
| `LINE_CHANNEL_SECRETS` | Optional (default off) | Multi-resort JSON map `{"<destination>":"<channel secret>"}` used to verify each LINE webhook against the signing secret of its claimed `destination` before normalizing. |
| `LINE_CHANNEL_ACCESS_TOKENS` | Optional (default off) | Multi-resort JSON map `{"<destination>":"<access token>"}` used for destination-scoped LINE AI reply/push fallback, loading indicator, profile lookup and thread push quota. |
| `LINE_CHANNEL_DESTINATION` | Optional (default off) | Pinned/default LINE bot user ID (`destination`) for single-bot verification/routing or legacy unscoped threads in multi-account mode. |
| `FACEBOOK_ACCESS_TOKENS` | Optional (default off) | Multi-resort JSON map `{"<page id>":"<page access token>"}` for Messenger AI replies, profile lookups and HUMAN_AGENT follow-ups. |
| `INSTAGRAM_ACCOUNT_ID` | Optional (default off) | Pinned/default Instagram professional account ID. |
| `INSTAGRAM_ACCESS_TOKENS` | Optional (default off) | Multi-resort JSON map `{"<instagram account id>":"<access token>"}` for Instagram AI replies, profile lookups and HUMAN_AGENT follow-ups. |
| `WHATSAPP_ACCESS_TOKENS` | Optional (default off) | Multi-resort JSON map `{"<phone_number_id>":"<access token>"}` for WhatsApp AI replies and follow-ups. |
| `WHATSAPP_BUSINESS_ACCOUNT_ID` | For WhatsApp booking messages | The WhatsApp Business account that holds our approved texts. See [Guest and staff messages](#guest-and-staff-messages-settings--notifications). |
| `META_APP_ID` | Optional (default off) | The Meta app ID that sends our replies. While unset, echoes are ignored. Once set, a reply staff write in Business Suite, Page Inbox, the Instagram app or the WhatsApp Business app is saved in the chat and pauses the AI. Echoes from this app are dropped. See [Native staff replies](#native-staff-replies-meta_app_id) before setting it. |
| `QUIET_MS` | Optional (default `2000`) | How long a social text line waits in case the guest is still typing, so lines sent close together get one answer. `0` turns the wait off (and with it `EARLY_DRAFT` and `LATE_REGENERATE`); the longest is 10 s. |
| `EARLY_DRAFT` | Optional (default on) | The AI writes its reply during that wait instead of after it, so the wait costs the guest nothing. The reply is sent only when the wait ends with no new line, no staff takeover and no yes owed. A draft only looks things up: a booking, hold, cancel or staff alert always comes from the real turn. A new line drops the draft and starts another. Cost: at most one extra AI generation per line, from a separate allowance as large as the reply limits, so AI calls can at most double. `0`, `off` or `false` turns it off. Logged as `concierge_turn` with outcome `draft` or `draft_dropped`, then `ai_drafted` when used. |
| `LATE_REGENERATE` | Optional (default on) | When a guest adds a text line while the AI is still writing a social reply, and that turn ran no booking, hold or cancel tool, the draft is dropped and written once more to answer every line. Cost: up to 2 AI generations per admitted reply (never more; a later line gets its own turn), and no extra admission. Worst-case wait for that reply is about 43 s (two 20 s generations plus dispatch). Late lines fold in at once, before their own quiet window ends. On LINE it applies only while the late line's reply token is under 15 s old. `0`, `off` or `false` turns it off. Also off while burst coalescing is off (`QUIET_MS=0`). Logged as `late_regenerate`. |

**Reply speed.** Every reply that reaches the guest logs one `reply_timing` line: `waitMs` (from the guest's newest line until the turn starts, so it includes the quiet wait), `generateMs`, `deliverMs`, `totalMs`, plus the channel, model, outcome and whether an early draft was ready. It never holds guest text. `concierge_turn` has the time per stage and look-up. A question the guest taps (website chips, and the dates, prices, tour, direct booking and airport buttons in chat apps) is answered from the villa records and Settings without the AI and logs model `quick_answer`; written policies, distances and typed questions always go to the AI.

A social chat is no longer flagged for staff 60 s after the guest's line while a live AI attempt is still running for it, or a retry is due within about 2 minutes. Staff are alerted when the retries run out and the turn is reconciled, when the next retry is more than about 2 minutes away (a provider asking to wait), or 5 minutes after the guest's line at the latest. Web chats keep the 60 s flag.

### Who answers in chat apps

Settings → Channels has one switch for each chat app (LINE, WhatsApp, Messenger, Instagram): **AI answers** or **Staff only**. Until an owner chooses, an app goes on as it was: **AI answers** (menu buttons included) where the AI has already answered a guest there, **Staff only** where it never has, so new keys alone never make the AI answer. The first answer worked out this way is saved, so a quiet app does not change by itself. Staff only still saves every message in Chats and marks it as waiting for staff. The people chosen for “a guest needs help” are alerted only once notifications are started (Settings › Notifications); until then nobody is told, so somebody has to look at Chats. The website chat has its own setting and is not affected. LINE sends us no copy of a reply typed in the LINE app, so answer LINE guests from Chats.

### How-to guides (`HOW_TO_GUIDES`)

How-to guides are on unless the Convex deployment has `HOW_TO_GUIDES=off`. Off hides every How to button, the guide list and its links at once, without a new deploy.

### Native staff replies (`META_APP_ID`)

Replies staff write in a Meta app arrive as echoes. Before setting `META_APP_ID` in Convex:

1. Subscribe the webhook fields for each channel:
   - Messenger: `message_echoes` and `standby`.
   - Instagram: `messages` (echoes already arrive on it) and `standby`. Setting `META_APP_ID` turns Instagram echo handling on at once.
   - WhatsApp (Business app coexistence): `smb_message_echoes`.
2. Turn off Meta's automated messages: Business Suite instant reply, away message and FAQ, Meta Business AI, and Instagram instant replies. They echo like a staff reply. Echoes that arrive within 5 seconds of the guest's message are saved without pausing the AI, but do not rely on that guard alone.
3. Test on one page: a reply from Page Inbox or the Instagram app should appear as a staff reply and pause the AI. An AI reply must not pause it. If an AI reply is recognized as ours under another app ID, Convex logs `META_APP_ID looks wrong`.

After a reply from a Meta app, the AI stays paused for that chat: staff who work in Meta's apps cannot see the desk, so resuming on its own would bring back double replies. The chat list marks such chats **AI paused**, and staff turn the AI back on from the chat's **More chat actions → Resume AI**.

Convex environment variables can be managed in the Convex dashboard or with:

```sh
npx convex env set --prod NAME value
```

Without `--prod`, the command changes the deployment this checkout is linked to (usually dev).

## Payment Mode

- Live bookings hold dates during card checkout. The signed `checkout.session.completed` event confirms the booking only when Stripe reports `paid` and the session, amount, and currency match. Expired checkouts release their holds; full Stripe refunds cancel and release the booking.
- Set a Stripe webhook destination to `https://YOUR-CONVEX-DEPLOYMENT.convex.site/stripe/webhook` and subscribe to `checkout.session.completed`, `checkout.session.expired`, and `charge.refunded`. Use the destination's signing secret in Convex.
- Set `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `SITE_URL` in the production Convex deployment. Do not activate live payment for demonstration inventory.
- `RESEND_API_KEY`, `EMAIL_FROM`, and `OWNER_NOTIFICATION_EMAIL` enable guest and owner notices after confirmation. A missing email setting is logged; it does not mark a payment failed.

## Calendars of other booking sites

- Connect each site per villa under **Admin → Hotel bookings → ⋯ → Calendar links**: paste our link for that site there, and its calendar link here. It is read at once and then every 30 minutes; what went wrong is on the site's row and, after a day, on Today.
- Each site gets its own link (`&for=<site>`), which also lists what the other sites sold. A link without `for` keeps working and lists our own stays and blocks only. The links are secret: change them if one gets out.
- Nights a calendar stops listing open after about six hours, or when staff open them. Sites read our links on their own schedule, so check before taking a stay by hand for the same day.

## Production Data

Seed scenarios are for a deliberately fresh, isolated deployment. They are **not** an upgrade or repair step for a nonempty production, development or Preview database. `maintenance/seed:seedAll` checks every application table and throws `Seed requires an empty database; <table> is not empty` if any contains a record, including when the requested scenario is `empty`. It never clears data or returns `already_seeded`.

After explicitly selecting a new empty local backend, choose `empty`, `demo-resort` (the default), `busy-weekend` or `two-branch`:

```sh
bun run convex run maintenance/seed:seedAll '{"scenario":"demo-resort"}'
```

`bun run seed` uses this same canonical internal function with the default scenario. There is no `seed:seedStaffServices` endpoint; do not try to add fixtures to an existing deployment. Vercel Preview builds seed their own empty branch backend (see Vercel Project Settings).

Current local/CI integration and guarded per-PR Preview initialization use the unchanged atomic `maintenance/seed:seedAll` only on their explicitly isolated backend. Its all-table nonempty refusal must never turn into an automatic reset. Current eval/demo scripts use `maintenance/chatEval:*`; fixture administration uses `maintenance/aiEval:seed`, `maintenance/aiEval:cancelTestBookings` and `maintenance/aiEval:cleanup` (the last requires `{"confirm":"AI-EVAL"}`). These are operator-only internal functions, and evaluation tools can still perform business writes. They, and `maintenance/staffAssistantEval:evalCase`, run only on a local backend: each one refuses before any read, write or model call unless the deployment's own URL is `127.0.0.1`, `localhost` or `[::1]` (`convex/maintenance/localOnly.ts`), so `--prod` and Preview deployments reject them.

Both AI evals (`bun run eval:ai-booking`, `bun run eval:staff-assistant`) take `--model`, `--key-file` (a path, or `-` for stdin) and `--max-usd` (default 5). They set the model and key on the local backend for the run and remove them afterwards. The key goes to the Convex command through stdin, so it is in no command line, log or result file; the throwaway backend's own folder may still hold it, so delete that folder. Each result in `output/ai-eval/` keeps, per case, pass or fail and why, tokens, cost and time. Prices are in `convex/concierge/aiPrices.ts`: a model without a price stops the run.

`two-branch` creates Koh Samui in Active and Phuket in Setup. Seed scenarios create no owner grants. To include the three example desk invitations in a disposable demo, pass `{"scenario":"two-branch","demoAccess":true}`. The default is `false`.

After an authorized multi-branch reset and backend deploy, run `maintenance/seed:seedAll` with `{"scenario":"two-branch"}`. Then grant the real owner and the designated recovery owner, in that order, using the procedure below. Have both owners sign in and claim their grants. Use `auth/owners:listOwners` to confirm both are claimed. The revoke command preserves at least one claimed owner.

To pause or resume automatic Production deployments on `main` (while keeping PR Previews building), use the built-in toggle commands:

```sh
bun run prod:deploy:status          # inspect local and origin/main state
bun run prod:deploy:pause           # set vercel.json git.deploymentEnabled.main = false
bun run prod:deploy:resume          # set vercel.json git.deploymentEnabled.main = true
bun run prod:deploy:pause -- --pr   # or open the toggle PR directly from origin/main
bun run prod:deploy:resume -- --pr
```

The daily **Production drift** workflow (`.github/workflows/prod-drift.yml`) fails and opens one issue, "Production is behind main", when a pause has been on for more than 3 days, or, with auto-deploy on, when `main` has commits that no successful Production deployment has shipped for more than 3 days. Manual `vercel deploy --prod` runs write no GitHub deployment record, so a hold is judged by its age. The issue closes itself once production catches up. A pause must never stay on silently.

## Admin Setup

To enable `/admin`:

1. Set `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` in Vercel.
2. Configure the Clerk `convex` JWT template.
   The Clerk Convex JWT template must include `email_verified` so Convex can reject unverified email addresses for staff access and invitation claims.
3. Set `CLERK_JWT_ISSUER_DOMAIN` in Convex.
4. After seeding, use the deployment admin credentials to run `bun run convex run auth/owners:grantOwner '{"email":"owner@example.com"}'` once for the real owner and again for the recovery owner. Replace the example address with each account's verified Clerk email. Each owner signs in and activates their grant. Claiming company ownership retires narrower Marketing grants bound to that account and pending Marketing invitations at its verified email. A later owner revocation therefore requires a fresh invitation for Marketing access.

Seed scenarios (`maintenance/seed:seedAll`) never create owner grants; owners are always granted explicitly through the deployment-admin CLI.

Missing Clerk or Convex configuration refuses app initialization. Configure a matching Clerk issuer and `convex` JWT template with audience `convex`; a signed-in user without a staff grant must still be refused protected operations.

### Owner Recovery

Use deployment admin credentials (adding `--prod` for production) for all `auth/owners:*` commands:

- **Lost Clerk account (same verified email):** run `bun run convex run auth/owners:grantOwner '{"email":"owner@example.com","rebind":true}'`. This clears the Clerk identity binding on the existing claimed owner grant so the verified email holder can sign in with their new Clerk account and claim the grant again.
- **Replace an owner:** grant a second owner with `bun run convex run auth/owners:grantOwner '{"email":"new-owner@example.com"}'`, have that person sign in and claim their grant, verify with `bun run convex run auth/owners:listOwners '{}'`, and then run `bun run convex run auth/owners:revokeOwner '{"email":"old-owner@example.com"}'`. (`revokeOwner` refuses to remove the last claimed owner.)

## Social webhook ingress

Configure callbacks on the **Convex HTTP site**, not the website. Root owns provider-console settings and secrets. The production URLs are:

| Channel | Production callback |
| --- | --- |
| LINE | `https://wary-toad-189.convex.site/line/webhook` |
| Facebook | `https://wary-toad-189.convex.site/facebook/webhook` |
| Instagram | `https://wary-toad-189.convex.site/instagram/webhook` |
| WhatsApp | `https://wary-toad-189.convex.site/whatsapp/webhook` |

Shared development uses the corresponding `optimistic-turtle-573.convex.site` host. Do not change either deployment from an implementation checkout. Isolated local HTTP actions use the local site's port, separate from the website port.

Put `LINE_CHANNEL_SECRET`, `LINE_CHANNEL_ACCESS_TOKEN`, each provider's `*_APP_SECRET` (or `META_APP_SECRET`), `*_VERIFY_TOKEN`, `*_ACCESS_TOKEN`, and graph versions in **Convex**. Set Convex `SITE_URL` to the public website origin so confirmation/payment/catalogue links work. WhatsApp stores the signed payload's phone-number ID, with `WHATSAPP_PHONE_NUMBER_ID` as a fallback. Replies send native cards on every channel and fall back to text if a provider refuses one; `MESSAGING_IMAGE_SECRET` in Convex and Vercel enables JPEG conversion. Staff replies use the authenticated Start admin route (`/api/admin/chat/reply`), which claims the reply and hands the send to the Convex action `messaging/adminReply:deliverChannel`, so the provider tokens, graph versions and pinned account IDs live in Convex only.

### Staff replies send from Convex

Staff replies to LINE, Messenger, Instagram and WhatsApp read only the **Convex** keys, the same ones the AI replies use. Each reply goes out from the account its claim checked. If a key is missing in Convex:

- **No token for the channel:** the reply is refused with "<channel> replies are not configured" and nothing is sent.
- **Messenger** with `FACEBOOK_ACCESS_TOKEN` and `FACEBOOK_PAGE_ID`: every reply goes out from that Page. A conversation recorded under another Page is refused before sending.
- **Instagram** with only `INSTAGRAM_ACCESS_TOKEN`: the reply goes to the conversation's recorded account, or to `/me` when none was recorded. No account is refused. Setting `INSTAGRAM_ACCOUNT_ID` pins one account: conversations under another account are refused, and unscoped threads use it.
- **LINE** with only `LINE_CHANNEL_ACCESS_TOKEN`: that token is used for every conversation and the destination is not checked. `LINE_CHANNEL_DESTINATION`, or a `LINE_CHANNEL_SECRETS` map with a single entry, adds the check.
- **WhatsApp** with `WHATSAPP_ACCESS_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID`: the reply goes out from the conversation's phone number ID, or from `WHATSAPP_PHONE_NUMBER_ID` when none was recorded. No number is refused.
- **No `*_ACCESS_TOKENS` map:** the single token is used for every account. Per-account routing needs the map in Convex.

Before merging the release that moved staff replies to Convex (#278), compare these key names (names only) between Vercel Production and Convex Production and copy any that are missing in Convex. A pinned ID or map that exists only in Vercel changes which account a reply uses, or whether it is refused.

The release after #278 removes `adminReply.complete`, the mutation builds before #278 use to record a staff reply they sent. After that, an instant Vercel rollback to a build from before #278 breaks staff social replies: the channel gets the reply, but the transcript never records it and the attempt times out.

### Multi-resort social account credentials (default off)

Single-channel deployments keep using `LINE_CHANNEL_SECRET` / `LINE_CHANNEL_ACCESS_TOKEN` and each Meta channel's `*_ACCESS_TOKEN` with no extra setup. To serve multiple resorts on separate bots, Pages, Instagram accounts or WhatsApp numbers, set the optional JSON maps (all default off):

- **LINE:** set `LINE_CHANNEL_SECRETS` (`{"<destination>":"<channel secret>"}`) in **Convex** and `LINE_CHANNEL_ACCESS_TOKENS` (`{"<destination>":"<channel access token>"}`) in **Convex**. Optional `LINE_CHANNEL_DESTINATION` pins one bot ID (or names the default bot for legacy unscoped threads and `STAFF_LINE_USER_ID` alerts). Inbound `/line/webhook` verifies raw request bytes using only the secret for the payload's claimed `destination` before normalizing; unknown, mismatched or missing destinations fail with HTTP 401. Outbound AI reply/push fallback, loading indicator, profile lookup, staff push and the desk's per-thread LINE push quota select the token for that thread's `destination`, and fail closed without using another bot's token if a legacy thread has no destination in multi-account mode.
- **Messenger, Instagram and WhatsApp:** set `FACEBOOK_ACCESS_TOKENS` (`{"<page id>":"<token>"}`), `INSTAGRAM_ACCESS_TOKENS` (`{"<instagram account id>":"<token>"}`) and `WHATSAPP_ACCESS_TOKENS` (`{"<phone_number_id>":"<token>"}`) in **Convex**. Optional `FACEBOOK_PAGE_ID`, `INSTAGRAM_ACCOUNT_ID` and `WHATSAPP_PHONE_NUMBER_ID` pin single-account deployments or select the default account for legacy unscoped threads. Unknown or ambiguous accounts are rejected before any provider call.

### Resort per channel account (`MESSAGING_ACCOUNT_PROPERTIES`)

Website chat already uses the villa the guest selected. A social, email or SMS conversation has no selected villa, so its callback promise (the villa's **Callback time**) and the email fact-draft scope come from this optional **Convex** variable. It is one line of JSON that maps each channel's authenticated receiving account to an existing property slug:

```sh
bun run convex env set MESSAGING_ACCOUNT_PROPERTIES '{"line":{"U0123456789abcdef0123456789abcdef":"north-villa"},"facebook":{"<page id>":"north-villa"},"instagram":{"<instagram account id>":"south-villa"},"whatsapp":{"<phone_number_id>":"south-villa"},"email":{"stay@north.example":"north-villa"},"sms":{"+66812345678":"north-villa"}}'
```

| Channel key | Account key |
| --- | --- |
| `line` | The webhook body's `destination` (the bot's user ID, LINE Developers Console → Basic settings → Your user ID). |
| `facebook` | The Messenger Page ID the signed event was sent to. |
| `instagram` | The Instagram professional account ID the signed event was sent to. |
| `whatsapp` | The signed payload's `metadata.phone_number_id`. |
| `email` | A resort address from `EMAIL_CHANNEL_ADDRESSES` (case-insensitive). |
| `sms` | An E.164 number from `SMS_TWO_WAY_NUMBERS`. |

A mapping applies only when the slug names an existing **active** property, and only to a conversation that has no villa yet: it never replaces a villa the guest, staff or an SMS consent already set, and never changes a callback time already promised. Older conversations without a villa acquire one on their next inbound message. Unset, malformed or unmapped accounts state no villa and no guessed time, so the guest is promised no specific time. Set each villa's hours in the property editor under **Callback time**. Two accounts mapped to different villas promise their own villa's hours.

Meta GET verification preserves `hub.mode=subscribe`, `hub.verify_token` and plain `hub.challenge`. Facebook and Instagram subscribe to `messages` and `messaging_postbacks`; WhatsApp subscribes to `messages`, and for booking updates also to `user_preferences` (a guest who presses WhatsApp's own stop button). LINE GET reports endpoint health; signed POST verifies actual durable acceptance. Keep client-certificate webhook attachment disabled unless certificate validation is separately implemented.

Ingress checks the signature against the raw request bytes, then awaits one transaction that deduplicates, records the event/user message and schedules work before returning 200. A failed transaction returns 503 for provider retry. No provider send or AI call runs inside ingress. Stripe and `/ical/export` keep their Convex paths.

An uncertain send requires owner reconciliation; replaying the provider webhook cannot cause an automatic duplicate send. LINE push requires explicit reply-token expiry rejection, never local age, a generic invalid/used token, a timeout or a crashed action.

## Email and SMS channels (staff-owned, staged)

Email and SMS conversations are answered only by staff. Inbound messages go to the chat desk inbox with AI paused; no automatic reply, AI draft or worker dispatch runs on these channels. All variables below belong in **Convex**, never in Vercel or any `PUBLIC_`/`NEXT_PUBLIC_` variable. Staff replies use the existing admin reply route, which hands email/SMS sends to the Convex action `messaging/staffInbox:deliverReply`, so Vercel needs no email or SMS provider keys.

| Name (Convex) | Stage | Notes |
| --- | --- | --- |
| `EMAIL_CHANNEL_INBOUND_ENABLED` | 1 · receive | `1` accepts signed `email.received` webhooks. With any other value they are acknowledged and dropped; signed events about our own emails that came back are still read. |
| `RESEND_INBOUND_WEBHOOK_SECRET` | 1 · receive | Signing secret of the Resend webhook, format `whsec_…`. Also needed to notice our own emails that come back ([Guest and staff messages](#guest-and-staff-messages-settings--notifications)). Example only: `whsec_ZHVtbXktZHVtbXktZHVtbXk=`. |
| `EMAIL_CHANNEL_ADDRESSES` | 1 · receive | Comma-separated resort receiving addresses, for example `hello@inbound.example.com`. Mail to other addresses is acknowledged and dropped. Replies use `local+<token>@domain` of the same address as Reply-To. |
| `RESEND_API_KEY` | 1 · receive, 2 · reply | Existing key. It must be able to read received emails (`GET /emails/receiving/{id}`), read sent emails (`GET /emails/{id}`) and send (a full-access key; a sending-only key cannot read). |
| `EMAIL_CHANNEL_REPLY_ENABLED` | 2 · reply | `1` lets staff reply from the desk. Otherwise the reply claim is refused and the inbox stays untouched. |

Resend prerequisites: verify the receiving domain (MX to Resend) and enable sending on the same domain so the resort address can be the From address; create a webhook for `email.received`, `email.sent`, `email.bounced`, `email.complained`, `email.failed` and `email.suppressed` pointing to `https://<convex-site>/email/webhook` (production `https://wary-toad-189.convex.site/email/webhook`). Verification uses the `svix-id`, `svix-timestamp` and `svix-signature` headers over the raw body, with a five-minute replay window. A duplicate delivery of the same email id is stored once. Each processing attempt claims the inbound row under a two-minute lease and schedules that row's own watchdog, so a crashed worker or a failed record leaves a pending row that is reclaimed when the lease ends; a redelivered webhook also re-kicks a due pending row. There is no global cron. Reading or recording is retried with backoff (up to 50% jitter, at most 30 minutes apart) up to six attempts in total, then the row is marked `failed` for an operator. While `EMAIL_CHANNEL_INBOUND_ENABLED` is off or maintenance is on, pending rows are left untouched; after turning it back on, run `bun run convex run messaging/staffInbox:resumePendingEmail '{}'` until it returns `0` (50 rows per run). One run spreads its fetches over about 12 s to stay under Resend's 10 requests a second, so wait about 15 s between runs. Running again sooner only inflates the counts: the claim lease still fetches each row once.

Staff can put a descriptive label and HTTPS link on one line (for example, `Villa tour: https://resort.example/rooms/pool`). The HTML email renders a clickable action, and the plain-text part retains the label and full address.

Threading: a reply joins an existing conversation only when it comes from the same sender to the same resort address (direct To/Cc recipients) **and** either reaches that conversation's private Reply-To alias (and DMARC did not fail) or, with a DMARC pass, references a message already in that conversation: the guest's own earlier mail or a staff reply. Anything else starts a new conversation, so a forged From or copied References header can never land in another guest's thread. Every stored reference is scoped to that resort address and guest address, so a copied Message-ID or the same ID at an independent resort cannot match. After Resend accepts a staff reply, its RFC Message-ID (not the Resend API id) is read with `GET /emails/{id}` (five read-only tries) or taken from the `email.sent` webhook, and stored only when the reported From and To match the conversation's resort→guest pair. A failed lookup never resends; the Reply-To alias still threads replies. The desk's session list and detail never return the Reply-To token; SMS consent appears only in the detail view, read from the live consent ledger. Email bodies are stored as plain text; HTML is converted to text and never rendered. Staff replies send a plain-text part and an escaped HTML part with `In-Reply-To`/`References`, and use the `Idempotency-Key` `staff-reply/<requestId>`. An unconfirmed send fails the attempt with a "check before resending" message; it is never retried automatically.

### SMS pilot (Twilio, Convex env only)

| Variable | Stage | Purpose |
| --- | --- | --- |
| `SMS_CHANNEL_INBOUND_ENABLED` | 1 · receive | `1` enables `POST /sms/webhook` for signed Twilio inbound SMS. Any other value returns `503`. |
| `SMS_TWILIO_WEBHOOK_URL` | 1 · receive | Exact trusted public HTTPS webhook URL (for example `https://your-deployment.convex.site/sms/webhook`). `X-Twilio-Signature` is verified **only** against this configured URL — never against `request.url` or `Host`. Missing or non-HTTPS values fail closed with `503`. |
| `TWILIO_ACCOUNT_SID` | 1 · receive, 2 · reply | Twilio Account SID (`AC…`). Verified on inbound webhooks when set, and used for Basic auth on outbound Messages API sends. |
| `TWILIO_AUTH_TOKEN` | 1 · receive, 2 · reply | Twilio Auth Token used to verify `X-Twilio-Signature` (HMAC-SHA1) and authenticate outbound sends. |
| `SMS_CHANNEL_SENDERS` | 1 · receive, 2 · reply | Comma-separated resort SMS senders (E.164 numbers and/or 1–11 character one-way alphanumeric sender IDs). |
| `SMS_TWO_WAY_NUMBERS` | 1 · receive | **Explicit allowlist (default off):** comma-separated E.164 numbers from `SMS_CHANNEL_SENDERS` confirmed to receive two-way inbound SMS and `STOP`/`START`/`HELP` replies. Leaving this unset or empty treats every sender (including E.164 numbers) as one-way. Alphanumeric sender IDs are always one-way. |
| `SMS_DEFAULT_SENDER` | 2 · reply | Optional default sender from `SMS_CHANNEL_SENDERS` pre-selected in the staff consent dialog. |
| `SMS_CHANNEL_REPLY_ENABLED` | 2 · reply | `1` enables staff-approved outbound SMS sends after live per-resort E.164 consent verification. Any other value fails closed before claiming. |
| `SMS_ALLOWED_URL_DOMAINS` | 2 · reply | Comma-separated registered HTTPS domains allowed in pilot SMS links (merged with `SITE_URL` HTTPS host). URL shorteners, `http://`, bare domains and unregistered domains are blocked under Thailand SMS policy. |
| `SMS_HELP_CONTACT` | 1 · receive, 2 · reply | Staffed contact route returned in `HELP` TwiML and **required** for one-way routes; outbound messages on one-way routes must visibly include this opt-out route for the guest. |

Twilio and Thailand pilot prerequisites: register the sender ID / phone number with Twilio for Thailand routes, register any full HTTPS landing domains in Twilio's Thailand URL whitelist and list the exact domains in `SMS_ALLOWED_URL_DOMAINS`, configure Twilio's inbound webhook to `POST https://<convex-site>/sms/webhook` with `application/x-www-form-urlencoded` only on numbers verified and explicitly allowlisted in `SMS_TWO_WAY_NUMBERS`, and test `STOP`, `START`, `HELP` (both with Twilio `OptOutType` returning empty TwiML and without `OptOutType` returning deterministic TwiML), and one-way desk opt-out before enabling `SMS_CHANNEL_REPLY_ENABLED=1`. Outbound sends never auto-retry after a network timeout or 5xx (`SmsUncertainError`); staff check the Twilio message log before resending.

## Guest and staff messages (Settings > Notifications)

Nothing new is sent until the owner presses **Start** there. Until then guests get the emails they always got. Start is refused until email or WhatsApp is set up and allowed: LINE alone only reaches guests who linked it. Every app but email is also off until the owner turns it on under **General rules**. All keys belong in **Convex**. Settings names the missing keys of email and WhatsApp, and of returned emails, never a value; for LINE it only says that our account or the LINE ID is missing.

| App | Convex keys | Outside the app |
| --- | --- | --- |
| Email | `RESEND_API_KEY` (full access: it also reads sent emails), `EMAIL_FROM`, `SITE_URL` (https) | The sending domain is verified in Resend. |
| Emails that come back | `RESEND_INBOUND_WEBHOOK_SECRET` | The Resend webhook to `/email/webhook` with `email.sent`, `email.bounced`, `email.complained`, `email.failed` and `email.suppressed`. It works without `EMAIL_CHANNEL_INBOUND_ENABLED`. Without it a wrong address goes unnoticed and no other app follows. |
| WhatsApp | `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET` (or `META_APP_SECRET`), `SITE_URL` (https) | A system user token with `whatsapp_business_messaging`, `whatsapp_business_management` and `business_management`; the webhook to `/whatsapp/webhook` with `messages` and `user_preferences`. The owner then sends our texts to Meta from Settings and waits for its answer. |
| LINE, for guests and staff | `LINE_CHANNEL_ACCESS_TOKEN`, `LINE_CHANNEL_SECRET` (several accounts: the maps `LINE_CHANNEL_ACCESS_TOKENS` and `LINE_CHANNEL_SECRETS`, and `LINE_CHANNEL_DESTINATION`), `SITE_URL` (https) for links in staff messages | The webhook to `/line/webhook`; the **LINE ID** under Settings > Business profile is the one of that same Messaging API account, because the link codes are sent to it. |

- WhatsApp goes only to a guest who said yes on that booking. LINE goes only to a chat the guest booked in or linked with a code. Staff link theirs with a code under Settings > Team.
- `GUEST_TRIP_VIEW_ENABLED=true` puts the My trip link into the messages. Without it they go out with no link.
- The German and French WhatsApp texts should be read by a native speaker before they are sent to Meta: a changed text is a new one there, and needs a new answer.
- To stop at once, press **Pause** (messages wait) or **Stop** (back to the old emails). `ARCH_RESET_PAUSED` holds these messages too.

## Deployment

Deploy with the Vercel Git integration or with:

```sh
vercel deploy --prod
```

If Vercel fails with `Vercel build environment detected but no Convex deployment configuration found`, add or refresh `CONVEX_DEPLOY_KEY` for that Vercel environment and redeploy.

## Verification

Ship only a commit whose pull request has a green `verify` check: CI runs every lane there. To run most of the same checks locally, for example without CI:

```sh
bun run verify
bun run test:e2e
```

`bun run test:e2e` uses a fresh local Convex and real run-owned Clerk test users. Supply only the three dedicated test fields in ignored mode-600 `.env.e2e.local` or CI; see [ARCHITECTURE.md](ARCHITECTURE.md). Without configuration, offline checks (`bun run typecheck`, `bun run lint`, `bun run knip`, `bun run test:unit`) do not invent backend placeholders. Run `bun run verify` only with actual app configuration. See the [operations runbook](docs/architecture/phase3f-operations.md).

After every Production release the `Live check` workflow (`.github/workflows/live-check.yml`, `scripts/live-check.mjs`) opens the home page in English and Thai, services, booking, one villa, sign-in and the staff sign-in gate in a browser. It fails on a page error, a missing file, a backend query that fails or no backend answer. It reads only: it blocks and reports any attempt to write. A broken page opens the issue "The live site has a broken page" with the steps to go back, and the next good check closes it. Nothing is rolled back automatically. Run it by hand with `bun run check:live` or from the Actions tab.

After an authorized deployment, root owns live acceptance. Coordinate any external message, payment/refund, seed or reset separately; local integration disables those business providers. Review these flows against the explicitly selected environment:

- Home page loads and hero media plays.
- Localized routes load.
- Villa pages open and galleries render.
- 360 viewer opens, shows a non-blank sphere, and closes cleanly.
- Booking funnel validates dates, guests, and guest details.
- Missing/invalid booking credentials refuse access.
- Live Convex booking redirects to Stripe Checkout; a signed test webhook marks it paid and queues both emails.
- Invalid Stripe and Meta webhook signatures are rejected.
- OTA imports block dates and the export feed includes confirmed bookings.
- `/admin` requires Clerk sign-in. Loading chat sessions requires a claimed owner or a claimed manager with a current branch assignment.
- Chat opens and returns either AI or fallback content.
- Mobile layout has no visible overlap in hero, booking, chat, or 360 tour views.

Email-based privileged access requires `emailVerified === true`; false or missing claims deny owner, staff and marketing access, including existing grants. Before rollout verify that **each Clerk environment’s convex JWT template** emits boolean `email_verified` for verified users, and rejects missing/unverified claims. Development was previously verified; production template verification remains required and unverified.

### Property gallery and room media

Convex serves new uploads by default. To enable direct R2 uploads on a deployment, configure
`R2_ENDPOINT`, `R2_STAGING_BUCKET` (private incoming files), `R2_PUBLIC_BUCKET`,
`R2_PUBLIC_BASE_URL`, and the bucket-scoped server credentials `R2_ACCESS_KEY_ID` and
`R2_SECRET_ACCESS_KEY`. Set `R2_PROPERTY_UPLOADS=1` only after testing the public media
host from the deployed editor and guest viewer. Removing the switch stops issuance.
Existing receipts can finish and previously saved URLs continue to work.

Production uses `https://media.helpgueststay.com`. The dedicated staging preview uses
`https://pub-faeea5112d2449d39cd91d93aa4c0603.r2.dev`. Allow PUT with Content-Type
and If-None-Match from the exact editor origin on the incoming bucket and expire its
objects after one day. Allow GET and HEAD from viewer and editor origins on the media
bucket. Keep published keys immutable so duplicated properties and record history
can continue referencing them.
