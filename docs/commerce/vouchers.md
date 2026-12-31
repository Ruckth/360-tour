# Gift vouchers: the rules

A gift voucher is money a guest paid ahead, held under a code. This page says what the code does and why. Who can do
what is checked on the server for every command; the screens only follow it.

## What a voucher is

- **Amount:** whole baht, ฿100 to ฿20,000, always sold at face value. No coupon or member price takes anything off it.
- **Two balances:** *paid* (the guest's money) and *goodwill* (a gift from the resort). They never mix. Goodwill is
  used first, counts as a discount on the bill, and is never paid back in money.
- **Code:** `GV-XXXX-XXXX`. One voucher has one working code. It keeps its history when the code is replaced.
- **Branch:** it works at the branch that sold it.
- **Who it is for:** whoever holds the code can use it. A name on it is only a label. If staff link a guest (or the bill
  has one and staff write no other name), it also shows in that guest's own account, with the code masked.

Vouchers on sale are made in Staff bookings › Packages & vouchers, also while selling is off. A change there is for
later sales only: a sold voucher keeps its amount and its days. A new resort starts with none.

## Selling

- Selling is off until the owner turns it on in Settings › Checkout rules. Vouchers already sold can always be used.
- The voucher and its code are made when the bill is paid, never before.
- No VAT on the sale: VAT is due on what the voucher later buys. The receipt of a voucher sale is not a tax invoice.
- A bill that sells voucher value can't be paid with a voucher.

## Paying with a voucher

- Staff type or scan the code. The bill then pays with it first, then with prepaid credit, then with cash, card,
  PromptPay or transfer. What the bill doesn't need stays on the code.
- At most two vouchers on one bill, prepaid credit counted as one of them.
- Not on a bill with a room stay. The button is there, greyed, with the reason.
- Nothing is taken until the payment is saved. The balance is read again in that same step, so two tills can't spend
  the same money: the second one is told, and the guest is never charged twice.
- Before Checkout asks a guest for money, it also checks that no other bill's guest is paying with the same voucher or
  credit right now. If one is, the second till hears it before the card, not after. Nothing is reserved: the other bill
  counts for ten minutes at most, and Not taken or a cancelled payment frees the voucher at once.
- A guest's invite reward credit is offered like their other credit, on the bill they are linked to. It is never used by
  itself.
- Taking the last item off a bill takes its vouchers off too, so the next guest never pays with them. Splitting a stay's
  bill does the same: both parts belong to the stay.
- Entering and taking off a code is in the bill's history, with the mask.

## Last day

- 365 days unless the voucher says otherwise. It works until 23:59 Bangkok time on its last day. No days of grace.
- The stored end is midnight *after* the last day. Every screen shows `lastUsableAt` (`convex/shared/commerce/validity`).
- After that, what is unused on a voucher sold alone is lost. Checkout refuses it at once; a nightly job writes it down.
- A paused voucher waits, and its last day moves by the days it was paused. So does one held by an open return.
- While it is paused, its last day is where Resume would put it today. Every screen shows that day, and Extend and Shorten
  compare with it: Extend can only add days. Past its old last day it is still "Paused", never "Ended", on every screen.
- "Expired, unused" is a figure of its own in Packages & vouchers: the paid value vouchers lost at their last day, in the
  month of that day. It adds up the ledger's `expire` entries, and the vouchers that have ended and wait for the nightly
  job. Bringing a voucher back changes nothing in it: the money stays counted once, and a second end adds only paid value
  that came back since. No VAT is recorded for it, and goodwill isn't counted.
- "Still owed to guests" stands beside it: what vouchers, package sessions and credit can still be used for today, with what
  was sold, used and refunded this month. A session counts its share of what the package cost. Goodwill has its own line and
  is in no sum, and so has the money of packages past their last day. A stopped voucher still counts until its last day: a
  new code brings it back. Only who may see every guest's amounts sees it.
- A last day set while a voucher is paused already counts the days paused so far. It moves on only by the days still to
  come, and the form says so.

## Changing a sold voucher

Every change needs a reason and is added to the voucher's history. Nothing is overwritten.

| Change | Cashier | Manager | Owner |
| --- | --- | --- | --- |
| Fix the name | yes | yes | yes |
| Extend, pause, resume, add goodwill | asks a manager | yes | yes |
| Bring back an expired voucher | no | yes | yes |
| New code (the old one stops at once) | no | yes | yes |
| Disable, take goodwill off | no | yes | yes |
| Shorten the last day (the guest's consent is written down) | no | no | yes |

A new code also brings back a disabled voucher, with its value. If its last day has passed meanwhile, a manager extends it
first: it was never written off, so it keeps its paid value.

An expired voucher that is brought back gets its lost value as goodwill: it can be spent, never refunded in money.

## Money back

- A sold voucher is refunded in money only on its own receipt, only while nothing was used, and only as "sold by
  mistake". Once part of it is used, that is refused.
- An item that was paid by voucher goes back onto the same voucher first, up to what that voucher paid. The rest goes
  back the way it was paid. With two vouchers, the first one used is filled first.
- If that voucher has expired or was disabled, a new code for that amount is made, good for 90 days.
- A sale can be voided as never paid only while its voucher is unused and hasn't expired.

## The code is money

- The full code is in one place: the gift slip. A manager can open it any day, a cashier only on the day the code was
  made. Each opening is written in the bill's history, with who did it.
- Everywhere else it is masked: `GV-••••-Q9XD`. Receipts, history, the customer display, approvals, the guest's account,
  Ask AI, logs, errors and addresses never carry it. `convex/shared/voucherCode` finds and masks codes in free text.
- The slip names the business (its name in Settings) and the branch. A voucher with nothing left has no slip.
- The slip and the shared text say the voucher is not for room stays. A cashier who can't open an older slip is told to
  ask a manager.
- The slip prints alone, or goes to the phone's share sheet as text. Its QR holds the code only, never a link.
- Ten failed codes a minute for each staff member, counted on the server, whatever the reason. After that nothing is
  looked up for the rest of the minute.
- The answer says what is wrong (not found, another branch, used up, expired, paused, disabled, replaced). Only somebody
  who holds a full real code gets such an answer, and the guest in front of the desk needs to hear it.

## Tests

`convex/pos/vouchers.test.ts` holds the money rules and who may do what. `convex/pos/vouchersRandom.test.ts` takes random
steps and checks after each that no satang appears or disappears. `tests/unit/voucher-code-privacy.test.ts` and
`tests/unit/customer-leaks.test.ts` hold the places a code may not reach. `tests/unit/pos-vouchers-ui.test.ts` works
through the desk's own screens. `tests/e2e/voucher-race.spec.ts` lets four tills spend one voucher at the same moment
on a real local backend.
