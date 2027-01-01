# Session packages: the rules

A package is one price for several parts: sessions of a service, products, and at most one gift voucher. This page says
what the code does and why. Who can do what is checked on the server for every command; the screens only follow it.
A voucher inside a package follows [the voucher rules](./vouchers.md), with the differences named here.

## What a package is

- **Sessions:** so many visits, for one or more services and the lengths chosen. *Paid* sessions are the guest's money;
  *goodwill* sessions are a gift from the resort. They never mix. Goodwill is used first and never paid back in money.
- **Price split:** the price is shared over the parts by what each costs alone, after a voucher takes its full value
  (Checkout rules can choose another way). The shares add up to the price, to the satang. A refund pays these shares.
- **A sold package keeps its own terms.** The bill freezes the version it sold: price, sessions, services, days, and the
  Checkout rules of that day. Changing the package makes a new version for later sales and changes nothing sold. The
  editor says so.

- **It can always go off sale**, whatever happened to what is inside. The editor names a service or product that is gone,
  so it can be taken out. To go back on sale, everything inside has to be there again.

Packages are made in Staff bookings › Packages & vouchers, also while selling is off. A new resort starts with none.

## Selling

- Two switches in Settings › Checkout rules, both off until the owner turns them on: packages of sessions only, and
  packages with a product or a voucher. Packages already sold can always be used.
- The bill needs a guest on file: the sessions are theirs from the moment the bill is paid.
- A product left open ("guest chooses") is chosen at the sale and leaves stock when the bill is paid.
- Not on a stay's bill, and a stay can't be added to a bill with a package.
- A discount comes off the sessions and products. The voucher inside keeps its full value, so a percentage is refused on
  a package with one.
- Checkout doesn't offer, add or take payment for a package with sessions nobody can book any more, or with a product
  that is gone. When only some services of a part are gone, it is sold for the others. What was sold keeps its terms.
- If the package was changed after it went on the bill, payment is refused until it is added again.
- VAT is counted at the sale, on everything but the voucher inside, unless the owner chose otherwise (below).

## Using a session

- On a visit's bill, "Use 1 session" makes that visit's row ฿0. Taking it off puts the price back. Nothing is used
  until the bill is closed.
- One session pays one visit: of a service and length that were sold, at the branch that sold it, for the guest who holds
  it (profiles merged into one count as one guest). A visit that names no guest asks first whether it is theirs, and is
  then linked to them.
- A package that can't be used now is shown with the reason: ended, paused, used up, another branch, a return is open.
- A bill that charges the stay itself can't take a session. Pay the stay on its own bill.
- The balance is read again in the step that closes the bill, so two tills can't use the same session: the second one is
  told, and nothing is taken. While another bill's guest is paying with the session, the second till is told before its
  own guest is asked for money.
- A session used by mistake goes back with "Return items" on that visit's receipt. The visit can then be paid with money
  or with another session; it counts on the day of the visit either way. A goodwill session given back after the last day is
  gone: a gift ends with the package.
- **The receipt of a visit a session paid for can't be voided.** That would leave a visit nobody paid for and a session
  that is gone. The session goes back with "Return items", and the screen says so where Void stands.
- A session used before the package was passed on can't be given back, not even after it is passed back: it belonged to
  the guest who used it. Staff are told so before they pass a package on.
- A missed visit uses no session. Its no-show fee is charged as for any other visit.

## Last day

- 180 days unless the package says otherwise, until 23:59 Bangkok time on its last day. No days of grace.
- By default the money of unused paid sessions is kept: they can't be used, but a manager can refund them or extend the
  package. So it isn't lost, and it has no place in "Expired, unused". Packages & vouchers says this in one line,
  and under "Still owed to guests" how much it is, apart from the packages that can still be used.
- The owner can choose in Checkout rules that sessions end with the package. Then no money can be refunded for them, and
  extending the package brings them back as goodwill. That unused money is not in the "Expired, unused" figure either.
- Each package follows the choice it was sold with.
- A paused package waits, and its last day moves by the days it was paused. So does one held by an open return.
- While it is paused, its last day is where Resume would put it today. Every screen shows that day, and Extend and Shorten
  compare with it: Extend can only add days. A day chosen then counts the days paused so far and moves on only by those still
  to come. Past its old last day it is still "Paused", never "Ended", on every screen.

## The package sheet

- Edit · History draws one dot for each session: used, paid and not used, goodwill, returned, each in its own shape, with the
  last day at the end of the row. Under it stands what a return of the paid ones gives back now, by the rule the return
  itself follows. It isn't shown while a return is open, nor to staff who can't open that receipt.
- Extend draws the sessions as they will be. Where extending turns paid sessions into goodwill while their money could
  still go back, it says so. Pass on draws which ones stay in this guest's history and which go, and the money that can still go back.

## VAT

- **At sale** is the default: all VAT counts when the package is paid, and none when a session is used.
- **At each use** can be chosen in Settings › Checkout rules, which says to ask an accountant first. Products still count
  at the sale. A paid session counts its share of the price when it is used, on that visit's ฿0 bill; a goodwill session
  counts nothing.
- Each package follows the choice it was sold with.
- **Before payment** the open bill, the guest's display and an invoice work out the VAT exactly as payment will: the same
  split, the same choice, nothing on a voucher inside. While that can't be known (a part has no price now), they say
  "Not known yet", and an invoice waits.
- The visit's bill stays ฿0 without VAT, because nothing is paid. The receipt of the package says its VAT counts with
  each visit, and the receipt of the visit names the VAT that counts there. Marketing's money report counts it that day.
- A session given back takes its VAT back on the day it goes back. If the visit is then paid with money, that payment has
  its own VAT.
- A refund paper takes back the VAT of the part that goes back, not a share of the whole package.
- Each used session keeps its number in the package, and with it its share of the price and its VAT. Uses take the last
  free one and refunds count from the first. In Profitability a session earns that share less its VAT.
- What was used and what was paid back add up to the price, with one exception. Under "At each use", when sessions came back and
  more were then refunded than came before the ones still used, the VAT values named on the papers can differ from it,
  once for each package, by at most about a quarter of the number of sessions in satang (12 sessions: 3 satang). Money taken,
  money paid back and the balances are always exact.
- Every visit a package pays for has its VAT worked out by itself, on its receipt, in Marketing and in Profitability.
- Money taken for a visit after its session was given back counts once in Profitability, on the day of the visit or
  later, also when the payment is dated before the giving back.
- Commission is worked out without VAT. The seller earns the same on a package whichever choice it was sold with.
- Sessions nobody used by the last day count no VAT. The app makes no tax invoice for a ฿0 visit.

## Changing a sold package

Every change needs a reason and is added to the package's history. Nothing is overwritten.

| Change | Cashier | Manager | Owner |
| --- | --- | --- | --- |
| Extend, pause, resume, add goodwill sessions | asks a manager | yes | yes |
| Pass on | no | yes | yes |
| Bring back an ended package | no | yes | yes |
| Take goodwill sessions off | no | yes | yes |
| Shorten the last day, or take a service away (the guest's consent is written down) | no | no | yes |

**Passing on** moves every unused session of the package, or none, to another guest on file. The last day stays the same.
How the guest agreed is written down; managers and the owner read it later in the package's history. A gift voucher in the package stays with whoever holds its code, and the screen says
so when there is one. A package sold as fixed to its guest can't be passed on.

## Money back

- A package that is partly used: the guest gets the paid share of what is unused. Five sessions for ฿5,400, two used:
  ฿3,240.
- After sessions were passed on, a refund still goes to whoever paid, and asks how the new holder agreed.
- A sale can be voided as never paid only while nothing in it is used, nobody else holds it, and nothing in it has ended
  with its value lost.

## Tests

`convex/pos/packages.test.ts` holds the money rules and who may do what; `convex/commerce/packages.test.ts` the editor's.
`convex/pos/packagesVat.test.ts` holds the VAT rules, `convex/pos/packagesProfit.test.ts` what the reports and
papers say after each command. `convex/pos/packagesRandom.test.ts` takes random steps and checks after each that no
session and no satang appears or disappears, and that the stored report rows are right. `tests/unit/pos-packages-ui.test.ts` and `tests/unit/admin-packages-ui.test.ts` work through the screens.
`tests/e2e/session-race.spec.ts` lets four tills use one session at the same moment on a real local backend.
