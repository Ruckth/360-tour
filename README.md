# 360 Tour

[![360 Tour · Direct resort booking with an animated villa floor plan](docs/readme/hero.webp)](https://tour.helpgueststay.com/)

Guests can explore a villa in 360°, book directly and plan activities in chat. Resort teams manage stays, appointments and payments from the same app.

[Try the live site](https://tour.helpgueststay.com/) · [Open the villa tour](https://tour.helpgueststay.com/rooms/pool-villa?tour=1) · [Run locally](#run-locally)

## From villa tour to booking

| Explore the villa | Choose dates | Plan a day |
| --- | --- | --- |
| ![Move from the living room to the pool](docs/readme/tour.webp) | ![Select two nights at ฿7,225 each for a total of ฿14,450](docs/readme/booking.webp) | ![Review a boat trip and massage in one conversation](docs/readme/chat.webp) |
| Tap a hotspot to see the next room or step outside. | Check the direct rate, perks and total for your stay. | Ask the concierge for several activities and confirm them together. |

## Behind the front desk

These walkthroughs use sample data and simplify some screen transitions. Select any animation to view it at full size.

| Daily arrivals | Guest inbox |
| --- | --- |
| [![Arrival and in-house counts update after check-in](docs/readme/today.webp)](docs/readme/today.webp) | [![A staff member reviews a suggested reply and answers a LINE chat](docs/readme/chats.webp)](docs/readme/chats.webp) |
| See who’s arriving and track check-ins throughout the day. | Review a suggested reply before sending it to a guest. |
| **Hotel bookings** | **Spa calendar** |
| [![Move a three-night stay and review the revised price](docs/readme/hotel.webp)](docs/readme/hotel.webp) | [![Reschedule a massage around a therapist’s break](docs/readme/spa.webp)](docs/readme/spa.webp) |
| Drag a stay to new dates and check the total before confirming. | Find a free slot around shifts, breaks and other appointments. |
| **Checkout** | **Guest profiles** |
| [![Take a PromptPay payment for a massage and sun cream](docs/readme/checkout.webp)](docs/readme/checkout.webp) | [![Search for a returning guest and open their profile](docs/readme/customers.webp)](docs/readme/customers.webp) |
| Put services and shop items on one bill and issue a receipt. | Look up a guest’s past stays, spending and membership tier. |
| **Stock and deliveries** | **Campaign results** |
| [![Receive spa oil and update the quantity on hand](docs/readme/stock.webp)](docs/readme/stock.webp) | [![Rank campaigns by return on ad spend](docs/readme/marketing.webp)](docs/readme/marketing.webp) |
| Record a delivery by lot and expiry date, then check the new balance. | Compare how much revenue each campaign generated per baht spent. |
| **Villa setup** | **Concierge answers** |
| [![Add a hotspot linking the living room to the pool](docs/readme/properties.webp)](docs/readme/properties.webp) | [![Approve an answer to a previously unanswered question](docs/readme/facts.webp)](docs/readme/facts.webp) |
| Connect panoramic scenes so guests can move between rooms. | Turn an unanswered question into an approved fact for future chats. |

## Run locally

Use **Node 22** and **Bun 1.4.5**. Follow the [local setup guide](docs/architecture/phase3f-operations.md) to configure a Clerk test tenant and a private `.env.dev.local` file before starting the app.

```sh
bun install --frozen-lockfile
bun run dev
```

The dev server starts TanStack Start and a local Convex backend. It seeds an empty database and keeps your data across restarts. Sign in with a configured test owner and activate the owner grant. Only run manual seed commands against an empty, disposable backend.

**Built with** TanStack Start (React, Vite, Nitro), Convex, Clerk, React Three Fiber and Three.js, deployed on Vercel.

### Development and testing

- [Architecture](ARCHITECTURE.md) covers feature ownership, the stack and validation.
- [Admin UX conventions](docs/guides/admin-ux.md) cover staff screens. Keep UX review screenshots out of the repo.
- [Deployment](DEPLOYMENT.md) covers environment variables, releases and production checks.

```sh
export VITEST_MAX_WORKERS=2
bun run check:fast          # Type checks, typed oxlint and cached ESLint
bun check                   # Full static gate: all three TypeScript projects and both linters
bun run knip                # Unused files, exports and dependencies
bun run test:dom <file>     # One UI test file (also test:pure, test:convex, test:guards)
bun run verify              # Full checks, unit tests and build
```

Full verification, unit suites, builds and end-to-end runs share a three-slot queue on each machine.

For end-to-end tests, configure the three Clerk test fields from [`.env.example`](.env.example) in a private `.env.e2e.local` file (mode `600`). Run `bun run test:e2e` to use a fresh isolated backend and dedicated test users. Production Clerk keys are refused.

<details>
<summary>Compare the tour renderers in Preview</summary>

On a Vercel Preview, open `/rooms/pool-villa?tour=1&tourRenderer=pannellum` to try Pannellum. The control is `/rooms/pool-villa?tour=1`. For the tap and reopen paths, omit `tour=1` and use the room's Explore button. The current viewer handles a failed trial load and full-detail requests. Both viewers and the hotspot editor show a panorama as it was taken. Arrow positions are saved as before; `src/lib/tour-geometry.ts` places them in the scene. Production URLs always use the current viewer.

When guests opt in to measurement, PostHog records `guest_performance` timings for the first interactive tour frame, the homepage calendar opening, and two booking milestones. Booking durations start when the funnel mounts. The first villa change includes the time the guest spends deciding. The date controls count as ready once mounted and the requested months have loaded. Timing properties exclude URLs, coupon codes, and booking details.

`tests/e2e/tour-renderer-trial.spec.ts` covers the trial renderer and its fallback in the `e2e-anon` Playwright project; Vercel Preview builds always include the trial; local builds include it only with `START_PANNELLUM_TRIAL=1`.

</details>
