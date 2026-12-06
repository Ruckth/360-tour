# Auralis Cove shop prototype — complete flow spec (v3)

Owner's request (2026-12-04): "Flow is not complete. Make it complete and refine UX/UI: Settings, POS, Shop, Customer profile."

## Files
- Edit **only** `output/shop-experience/src/prototype.src.html` (≈43 KB, vanilla JS + inline CSS, no framework, no network).
  `{{HERO_IMG}}` is the slot for the pavilion photo. Use it as `src="{{HERO_IMG}}"` wherever the photo appears (any number of times).
- Build: `python3 output/shop-experience/tools/build.py` → writes `class-studio-prototype.html` (self-contained, ≈570 KB). Never hand-edit the built file and never read it (it is mostly base64).
- Screenshots + console/overflow check: `node output/shop-experience/tools/shoot.mjs <built.html> <states.json> <outdir>` (Playwright from the repo's node_modules; run from `/Users/macbook/Development/360-tour`).
- Previous version: `archive/class-studio-prototype-v2-2026-12-04.html` (do not edit).

## The three points (keep these concepts)
- **Booking point** — booking types: `timed` (a specific date and time), `dated` (a day, any session with space), `open` (an open-date pass).
- **Payment point** — payment terms per booking type: `full` (pay in full online), `deposit` (deposit online, balance at the shop), `shop` (pay everything at the shop). Online methods: PromptPay, Card. Shop methods: Cash, Card, PromptPay.
- **Queue point** — when a guest without a fixed slot, or a walk-in, gets a queue number: `arrival` (every unscheduled arrival), `full` (only when the session is full), `off` (no queue; offer another time).

## Four surfaces, one shared state
The demo bar switches between **Customer: Shop · My profile** and **Staff: POS · Settings**. Every surface reads and writes the same in-memory state, persisted to `localStorage` (one versioned key, e.g. `auralis-shop-demo-v3`, wrapped in try/catch). "Reset demo" restores seed data. Deep links for screenshots: `#shop`, `#profile`, `#pos`, `#settings` (optionally `#shop/<serviceId>`).

### Seed data
- Days on sale: Sat 5 Dec (today for POS), Sun 6 Dec, Mon 7 Dec.
- Services (3):
  - `movement` Morning movement — group class, ฿900/guest, 60 min, 8 seats, sessions 08:00 and 10:00; terms timed=deposit (฿300 fixed), dated=shop, open=full; online PromptPay+Card; shop Cash+Card+PromptPay; queue=full; free cancellation until 24 h before, later the deposit is kept. Uses the photo.
  - `massage` Private Thai massage — private, ฿1,200, 60 min, 1 guest, sessions 10:00, 13:00, 15:00; timed=full only; online Card; shop Cash+Card; queue=off; free cancellation until 24 h before, then no refund.
  - `soundbath` Sunset sound bath — group, ฿1,100/guest, 45 min, 10 seats, session 17:30; open=full, dated=deposit 25 %; queue=arrival; free cancellation until 48 h. (No photo: use a tasteful tinted card/illustration.)
- Customers: Maya Chen (the signed-in demo guest, +66 81 234 5678, maya.chen@example.com) with: 1 past completed visit + receipt, 1 upcoming timed movement booking with ฿600 balance, 1 open-date sound-bath pass (paid in full). Other customers fill today's rosters (Alex Tan, Nina Park, Mali S., Leo Morgan, Sam Ortiz, Anya Rao…) with mixed payment states (paid in full / deposit paid / pay at shop) and some already checked in.
- Receipt numbers: `R-0001…`; booking references: `AC-101…`. Prices are integers in baht. All money through one formatter (`฿1,200`).

### Data model (suggested)
- `services[id]`: details (title, type group|private, price, duration, capacity, description, photo?), `schedule` (start times, default room/staff plan), `policy` (listed, terms{timed,dated,open}, deposit{kind fixed|percent, value}, online[], shop[], queue, cancel{freeHours, late: keep-deposit|no-refund}, maxGuests).
- `sessions`: {serviceId, day, time, limit, plan[], roster: bookingIds, queue: [{bookingId, number}] }.
- `bookings`: {id, ref, customerId, serviceId, type, day, sessionId|null, guests, unitPrice, total, terms snapshot (copy of the policy parts that applied at booking time), status: booked|queued|checked-in|completed|no-show|cancelled, queueNo, payments: [{id, amount (negative = refund), method, channel online|shop, receiptNo, at}] }. `paid = sum(payments)`, `balance = total − paid`.
- `customers`: {id, name, phone, email, notes}.
- Existing bookings keep their **terms snapshot**: later settings changes never change what an existing booking owes.

## Surface 1 — Shop (customer; phone first, 390 px)
1. **Shop home**: service cards (only listed services): image or tinted art, type, duration, price "from ฿x / guest", the booking types offered as small labels, "Book". Empty state when nothing is listed.
2. **Service page / booking**: hero, booking-type selector (only enabled types; hidden if one), day chips (not for open), time slots with seats left / Full (timed only), guest stepper (1…min(maxGuests, seats left); private = 1 fixed), sticky summary: price × guests, **Due now**, **Pay at the shop**, cancellation line. Primary: "Continue".
3. **Your details**: name, phone, email prefilled from Maya's profile (editable; inline validation). "Booking for someone else" not needed.
4. **Payment**:
   - due now > 0: method choice limited to the service's online methods. **PromptPay** shows a QR (generated SVG pattern is fine) with the exact amount, payee "Auralis Cove", and a demo "I've paid — simulate bank confirmation" button. **Card** shows demo card fields (prefilled test card) + "Pay ฿x"; a demo link "Simulate a declined card" shows a recoverable error.
   - due now = 0: "Reserve — pay ฿x at the shop".
   - Re-check seats at confirm; if gone, return to booking with a clear message.
5. **Confirmation**: reference, check-in code (QR-like SVG + reference), visit, paid/balance with methods, what happens on arrival (depends on booking type + queue rule), "View in My profile", "Book another service".

## Surface 2 — My profile (customer; phone first)
- Header: name, contact, "Edit details" (inline form, saved to the customer record; POS sees it).
- **Upcoming**: cards per booking: service, when (or "Open date · use any day"), status chip, balance due, actions:
  - **Show check-in code** (sheet with large code).
  - **Pay balance online** (if an online method exists and balance > 0) → same payment sheet → receipt.
  - **Reschedule** (timed: pick another session with space; dated: another day) — free inside the free-cancellation window, otherwise not offered (explain why).
  - **Cancel** → shows refund preview per the booking's terms snapshot (full refund inside the window; outside: deposit kept / no refund) → confirm → refund recorded as negative payment with a receipt, seat released.
  - Live queue state when queued: "You are Q3 · 1 guest ahead".
- **Passes**: open-date passes ("Show at the front desk any day").
- **History**: completed, no-show, cancelled.
- **Receipts**: every payment and refund, online and at the shop, with receipt number, method, channel.

## Surface 3 — POS (staff front desk; tablet 820 px and 1280 px)
- Top bar: day (defaults to today, Sat 5 Dec), service filter (All / each), search box (reference, name or phone across all bookings) and "**New sale**".
- **Sessions rail**: today's sessions across services with booked/limit, checked in, queue count; selecting one shows its roster.
- **Roster rows**: name (opens the customer record), ref, guests, booking type, payment chip (Paid / ฿600 due / Pay at shop ฿900), status, and one primary action:
  - balance > 0 → "**Check in · collect ฿x**" opens the **payment drawer**: amount, shop methods only (per the booking's snapshot), Cash with tendered amount → change; Card/PromptPay → "Payment received". Confirm → receipt issued, guest checked in. Also "Collect only" without checking in.
  - balance 0 → "Check in".
  - after start time and not checked in → "Mark no-show" (deposit kept per terms; seat freed).
- **Arrivals (passes & day bookings)**: dated bookings for this day and open passes found by search. "Check in" places the guest into a session with space or the queue according to the booking's queue rule; collects any balance first.
- **Queue panel**: Q numbers, name, waited time; "Call next" (enabled only when a seat is free), "Remove". Calling checks the guest in. Queue numbers are per session and visible in the customer's profile.
- **New sale (walk-in)**: service → session (or queue if full and the rule allows) → guests → name/phone (find existing customer or create) → take full payment by a shop method → receipt → checked in (or queued).
- **Customer record drawer**: contact, notes, all bookings with balances, receipts, "Collect balance".
- **Takings (today)**: totals by method (Cash / Card / PromptPay) and channel (Online / Shop), refunds, outstanding balances for today's guests, receipt list. Updates live.
- **Session plan** (rooms/staff) for the selected session: read-only chart with "Adjust for this session" (keep the existing editor + validation from v2). The default plan lives in Settings.

## Surface 4 — Settings (staff; desktop 1280 px, usable at 820 px)
- Left: service list with visibility status ("In shop" / "Hidden"); select to edit. Section nav per service:
  1. **Details** — name, type (group/private), price, duration, capacity, description.
  2. **Schedule** — session start times (add/remove), days on sale, default room/staff plan.
  3. **Booking & payment** — enable each booking type and choose its payment terms; deposit fixed/percent.
  4. **Payment methods** — online methods; shop methods.
  5. **Queue & check-in** — queue rule.
  6. **Cancellation** — free-cancellation window (none / 24 h / 48 h), after the window (deposit kept / no refund), max guests per booking.
  7. **Visibility** — show in the shop.
- Live customer preview card (what the shop will show), unsaved-changes bar with Save / Discard, validation (keep v2's rules and add: price > 0, capacity ≥ booked seats, at least one session time, private capacity = 1, deposit < price).
- Saving updates the Shop immediately; existing bookings keep their snapshot terms (say so in the UI).

## End-to-end scenarios that must pass (write them as a Playwright test)
Write `output/shop-experience/tools/flow-test.mjs` (Playwright, same style as `shoot.mjs`) that loads the built file fresh and asserts, printing PASS/FAIL per scenario:
1. **Settings → Shop**: hide Sunset sound bath → it disappears from Shop home; change Morning movement deposit to 50 % → Shop shows due now ฿450 for one guest; existing Maya booking still owes ฿600.
2. **Shop booking with deposit by PromptPay**: book Morning movement timed Sat 10:00 for 2 guests → due now = 2 × deposit → QR → simulate paid → confirmation shows reference, balance; seats left drop by 2 in Shop and in POS roster.
3. **Declined card** then success with Card on the massage (full payment) → receipt in My profile.
4. **POS collects the balance**: the new booking's row shows "Check in · collect ฿x" → pay Cash ฿2,000 tendered → change shown → receipt → checked in; My profile shows checked in, balance ฿0, the shop receipt; Takings cash total rises by the balance.
5. **Queue**: sound-bath open pass (queue=arrival) checked in at POS → gets Q1 → My profile shows "Q1"; Call next → checked in.
6. **Walk-in sale** on a full session with queue=full → queued; with queue=off → blocked with "offer another time".
7. **Cancel within window** → full refund receipt, seat freed; **cancel outside window** → deposit kept, refund preview says so.
8. **Reschedule** a timed booking to another session → rosters update on both sessions.
9. **No-show** after start → history shows No-show; takings unchanged.
10. **Persistence**: reload keeps state; Reset demo restores seed.
11. No console errors and no horizontal overflow at 390, 820 and 1280 px on every surface.

## Quality bar
- Brand: cream/paper, navy `#1d293d`, gold `#8b651e`, Cormorant Garamond display + Manrope UI, 12 px radius; light theme only. Calm, editorial, resort feel for customer pages; dense but clear for POS.
- Plain, short English. Use the same labels for booking types and payment terms on all four surfaces.
- Tap targets ≥ 44 px on customer and POS screens; visible focus; status never by colour alone; `aria-live` for status messages; labels on every input.
- Keep code readable: small render functions per screen, one `act()` dispatcher, one `save()` for persistence. No external libraries, no fonts from the network required (fallback stacks fine).
