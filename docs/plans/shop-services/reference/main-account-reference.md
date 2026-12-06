# Main's guest account: reference for the prototype's My profile

Source: `origin/main` @ b43a7d8e (account from #162, fixes in #163). Labels are the English strings in `messages/en.json` (`Account`, `AccountBookingActions`, `AccountContacts`, `AccountSelfService`). Section eyebrows render uppercase.

## 1. Navigation and IA

- **Entry:** the header's `CircleUserRound` icon (aria "My account") opens `/account?from=<shop page>`. The booking success page links "See your bookings in My account" to `/account/bookings`.
- **Routes** (all `noindex`): `/account` · `/account/bookings` · `/account/bookings/$bookingKey` (`stay:<id>` or `service:<id>`) · `/account/points` · `/account/wallet` · `/account/settings`.
- **Shell:** `‹ Back to the resort` (to `?from=`) on the left and an outline `Sign out` on the right.
  - Desktop: underline tabs **Overview · My bookings · My points · Wallet · Settings** (`border-b-2 border-gold`).
  - Phone: a fixed 5-column bottom nav, **Home · Bookings · Points · Wallet · Settings** (lucide `House, CalendarDays, Sparkles, WalletCards, Settings`; active icon `text-gold-text`).
  - Booking detail keeps Bookings active and shows `‹ Back to my bookings`, or "Back to my points" / "Back to wallet" when `?back=` is set.
- **Sign-in gate:** eyebrow "Your resort account", h1 "Sign in to your account", three benefit bullets, and Clerk `SignIn`.
- **Link gate:** an unlinked sign-in sees a reason page, such as "Connect your bookings" (`Connect my bookings`), "Verify your email first" or "Your account starts with your first booking" (`Create my account`).

## 2. Screens

**Shared states:** skeleton rows while loading. A failed read shows "We couldn't load this right now. Nothing has changed on your account." with `Try again`. Each section fails on its own.

### Overview (Home)
1. A serif h1 with the guest's name (hidden on phones), then "Guest since {Month Year} · member until {date}".
2. **PassCard** (400px max, `aspect-[1.586] rounded-2xl`, navy gradient over a pool photo). Front: "Guest card" or the membership, the name, and points with an "Expire {date}" chip linking to Points. Back: "Valid until", "Member discount", "Guest since", "Earning". `Flip`/`Front`. **The account has no QR code or check-in code anywhere.**
3. "{n} active bookings · Next {date}" row, linking to My bookings.
4. Left: **YOUR STAY** (in house only), **VILLA ACCOUNT** (open bills, "To settle" total, "Settle at the front desk or with the concierge."), **COMING UP** (next booking, or "Nothing booked ahead yet." + `Book a stay or spa`). Right: **WALLET** ("{n} items you can use", "Open wallet").

### My bookings
Title "My bookings". Sections **NOW AND UPCOMING** ("Book another" link; empty "Nothing booked ahead yet.") and **PAST AND CANCELLED** (empty "No past bookings yet."). Older bookings: `Browse booking history` (Villas/Services, `Load older activity`).
- **Row:** a 48px calendar chip, the title, then `StatusLabel` · when · "{n} guests" · "Ref. {ref}" and a chevron.
- **Statuses:** "Awaiting payment" (amber), "Upcoming" (sky), "Staying now"/"In progress" (emerald); "Ended", "Completed", "Cancelled", "Missed" (muted).

### Booking details
In order:
1. Back link, then the header: status, serif h1, "{when} · {n} nights · {n} guests", "Reference {ref}". A pending booking adds a warn Notice ("…held for you while that happens").
2. **PAYMENT:** "Total", "Paid", "Refunded" (above 0 only), bold **"Still to pay"**, then "Pay the remaining amount at the resort or with the concierge." **No receipts, no payment methods, no online payment.**
3. **SERVICES IN THIS STAY**, or "Part of your stay: open the stay".
4. **POINTS:** entries, or "Points from this booking appear after it's completed.", plus "My points".
5. **CHANGES AND CANCELLATION:** the recorded policy text, or "…wasn't recorded online".
6. **CHANGE OR CANCEL** (rules below).
7. **NEED HELP?**: `Message the concierge`, `Book again`, `Add an experience`.

**Change or cancel** (`guestBookingPolicy.ts`). The file says: "every refund, paid cancellation and date or time change is a request the resort handles".
- **Modes:** cancel is `self | request | wait | unavailable`; change is `request | unavailable`. Change is never self-service.
- **Self-cancel** is allowed only for something unpaid, unconfirmed, in the future, with no deposit, package, resort bill, attached services or open checkout.
- **Otherwise** the screen explains why, for example "Money has been paid on this booking, so the resort handles cancelling it and any refund, under your cancellation policy."
- **Buttons:** `Ask to change dates` / `Ask to change date or time`, and `Cancel booking` (self) or `Ask to cancel`.
- **Self-cancel dialog:** "Cancel this booking?" ("Nothing has been paid on this booking, so there is nothing to refund."), `Keep booking` / `Cancel booking`.
- **Request dialog:** "Ask the resort to cancel" or "Ask to change your dates", optional dates and a message, `Send request`. It creates a staff **To chase** follow-up and then shows "You asked to cancel on {date}. The resort will contact you."
- **A refund amount is never shown.**

### My points
A serif balance with "Your {n} points expire on {date}… Each new earning extends this date.", tiles Earned / Redeemed / Expired / Reversed, the earning rule ("Points aren't money; to use them, ask at the resort."), and **HISTORY** with filters and rows that link to the booking.

### Wallet
A swipeable PassCard carousel (member, voucher, package, credit), the **IN YOUR WALLET** list ("3 sessions left", ฿, "10% off"), a detail with Use at / Valid until / Last used, `Show at checkout` (a dialog), and **HOW YOUR WALLET WORKS**. No codes, payment methods or receipts.

### Settings
"Keep your details current so the resort can reach you about your stays."
- **NAME AND CONTACT:** Full name with `Change`. Email and Phone are read-only; `Change email` / `Change phone` verify in Clerk, then `Update guest profile`. Birthday and Anniversary (month + day).
- **OFFERS AND NEWS:** On/Off per channel (Email, Phone or SMS, LINE, WhatsApp, Messenger). `Turn on` needs a ticked consent.
- **STAY PREFERENCES:** Dietary needs, Pillow, "Celebrating something?", Language for messages.
- **YOUR DATA:** `Download my data`, `Ask to delete my data` (reply within 30 days).
- **SIGN-IN AND PRIVACY:** `Manage sign-in and email`, `Sign out`.

## 3. Visual language

| | Main | Prototype |
|---|---|---|
| Fonts | `font-serif` Cormorant Garamond, `font-sans` Manrope | same |
| Navy | `--primary: oklch(0.28 0.04 260)` = **#1d293d** | #1d293d (identical) |
| Gold text | `--gold-text: oklch(0.53 0.11 72)` ≈ #92600b; `--gold` ≈ #daa24f for rules and bars | #8b651e / #735114 |
| Ground | `--background` ≈ #fbfaf8, `--muted` ≈ #f3f0ea, `--border` ≈ #d0cdc8 | #f8f6f0, #f2eee3, #dcd9d1 |
| Radius | `--radius` 10px; buttons and Notice `rounded-lg` (14px); pass `rounded-2xl` | 12px / 8px |
| Width | `max-w-5xl`, `px-4 sm:px-6`, `pt-20 md:pt-24` | 880px with a 240px sidebar |
| Structure | **No cards.** Eyebrow `SectionTitle` (`text-xs font-bold uppercase tracking-[0.16em] text-gold-text` + `h-px bg-border` rule), `ItemRow` hairline lists (`min-h-14 border-t`), serif `PageTitle` (`text-3xl md:text-4xl`). Only the PassCard is a card. | Bordered white cards, cream money strip |
| Pills | filled `rounded-full px-2 py-0.5 text-xs`, no border | bordered |
| Dialogs, icons, theme | bottom sheet below md; lucide; dark mode | sheets/drawers; glyphs; light only |
| Mobile inset | content `pb-[calc(5.5rem+env(safe-area-inset-bottom,0px))]`; nav `pb-[env(safe-area-inset-bottom,0px)]`, items `min-h-14 text-[11px]` | n/a |

**Same brand, different layout grammar.** Main is editorial: eyebrow rules and hairline rows, not boxed cards.

## 4. Staff customer profile (`/admin/customers/$id`)

**How staff get there:** the Customers directory or a work queue, or "View customer" on a booking's Customer card (`GuestCustomer.tsx`). Staff never see the guest's account screens.

**`CustomerProfile`** (cards `rounded-xl border bg-card p-4 sm:p-6`):
- **Header:** initials avatar, name, masked contact with `Show contact`, `Edit profile`, `Open checkout`, and the ⋯ menu (Archive, Merge).
- **Sticky jump bar:** Money · To chase · Value · Stays · Activity · Benefits · Consent · History.
- **Cards:** **Money** (POS spend, Unpaid bills, Balances), **To chase** (guest requests land here), Value, **Stays** (Cancel, Move stay), Timeline (includes receipts), **Notes** ("For staff only."), Membership, Occasions, Consent, **`GuestSelfServiceCard`** ("Guest-stated preferences", "Personal data requests"), "Packages, vouchers & credit", Chats, Reviews, and "Duplicates & history" (`GuestAccountLink`: "Guest account connected · {date}", `Disconnect sign-in`).
- **Phone:** a sticky bar with `Contact` and `Open checkout`.

## 5. Gap map

| Prototype feature | Verdict | Where / how |
|---|---|---|
| Sidebar: avatar, contact, `Edit details`, visit stats | Conflicts | Replace it with Overview's name line, PassCard and "{n} active bookings" row. |
| "Upcoming & passes" / "Past & receipts" toggle | Conflicts | Use main's tabs, then NOW AND UPCOMING / PAST AND CANCELLED. |
| Queue banner | Main lacks it | Add a `Notice role="status"` at the top of Overview and under the booking-detail header. Add a status "In queue · Q{n}". |
| Check-in code (QR) | Main lacks it | A button under "Reference" in booking detail. It opens a bottom sheet modelled on "Show at checkout". |
| Pay the balance online | Main lacks it | A primary button under "Still to pay". Reword the note under it to include online. |
| "Paid online / at the shop / Due" strip | Conflicts | Use Total / Paid / Refunded / Still to pay. The channel split moves to receipts. |
| Reschedule ("Move my booking") | Conflicts | Main only has `Ask to change date or time`. Self-service needs a new policy mode, which is an owner decision. |
| Cancel with split-refund preview | Conflicts | Main self-cancels only unpaid bookings and never shows a refund. A paid self-cancel needs a new mode. Then show Paid / Kept / Refund inside "Cancel this booking?". |
| Open passes | Main lacks it | Rows in NOW AND UPCOMING ("Open pass · any day"). Not in Wallet, which has no refs or payments. |
| History | Main has it | PAST AND CANCELLED and `Browse booking history`. |
| Receipts | Main lacks it | A new **RECEIPTS** section after PAYMENT in booking detail. |
| Edit name/phone/email form | Conflicts | Settings: name uses `Change`; email and phone only through verified `Change email` / `Change phone`. |
| Toasts | Conflicts | Inline `role="status"` lines ("Name saved."). |
| POS record: notes, receipts, Collect, staff Cancel | Main has it in part | Notes, Timeline, Money/`Open checkout` and Stays (Cancel). Check-in, the queue and the policy-or-full refund choice are desk-only additions. |

**Main features the prototype lacks:** sign-in and link gates, PassCard, Points, Wallet, Villa account (open bills), per-booking points and policy text, requests to the resort, `Message the concierge`, Settings (consent, preferences, occasions, data download and deletion, sign-out), dark mode and locales.

## 6. Recommendation

1. **Rebuild My profile as "My account" on main's IA.** That means main's shell, tabs and phone bottom nav with the exact labels above. Points, Wallet and Settings can be static copies of main's screens with demo data.
2. **Drop the sidebar, avatar, segmented control and boxed booking cards.** Use main's grammar from section 3.
3. **Shop actions belong on booking detail** (`/account/bookings/<key>`), not on the list, at the spots in the gap map.
4. **Decide the policy conflict explicitly.** Main's backend lets a guest self-cancel only unpaid bookings and never move one. The prototype assumes paid self-cancel with a split refund, and self-reschedule. Either:
   - (a) show main's request flow (`Ask to cancel`, To chase), or
   - (b) mark these as new modes in `guestBookingPolicy` for shop products whose terms are machine-readable.

   Keep main's labels either way ("Cancel this booking?", `Keep booking`).
5. **Map shop phases to main's status labels:** Upcoming, new "In queue · Q{n}", In progress, Completed, Missed, Cancelled, Awaiting payment.
6. **Contact edits follow Settings:** name uses `Change`; email and phone use verified change only.
7. **POS record: borrow CustomerProfile's vocabulary and order, don't copy the page.** Keep a quick drawer with masked contact, "Money", "To chase" (the guest's requests), bookings, "Notes", "Guest account connected · {date}", and an `Open profile` link.
