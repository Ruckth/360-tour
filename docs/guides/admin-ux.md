# Admin UX conventions

Keep these settled choices consistent when changing the admin interface.

- Use strong selected styling for the checkout payment/mode track, including Split, and for the cancellation choice between keeping a payment and recording a refund. Choose the subtle tone explicitly for low-emphasis filters and chips. Cash quick amounts use a light fill and ring so Confirm stays prominent.
- Put secondary explanations behind the information disclosure. Keep required context, validation, amounts and primary actions visible.
- Receipt-line Refund is a neutral ghost button; Link appointment is outlined. Refund forms retain the order number and service context.
- The hotel month grid grows with its content and uses page scrolling. Show “+N more” only when content actually overflows.
- Coupon editing uses one column, capped at `max-w-3xl`. Show the summary below a valid discount. The line-discount placeholder is “0%”.
- Team settings are left-aligned and capped at `max-w-4xl`. Reserve the actions column on every row. Pending invitations use an amber expiry badge; expired invitations use the destructive tone.
- Mark arrived sits beside the appointment status. Label money taken elsewhere “Record external payment…” with an information disclosure on both stay and appointment sheets.
- Show “Covered” only when every split-payment row has an amount. The server decides approval validity; the client displays expiry without blocking based on its own clock.
- Guard unsaved drafts on in-app navigation and reload/close. Do not invent browser history entries to intercept Back/Forward. The one place that adds any is `platform/panel-history.ts`, for open sheets and dialogs.
- Back closes the top sheet or dialog, as Escape does, and leaves the page alone. `Sheet` and `Dialog` do it by themselves; `backCloses={false}` opts one out. A panel in the address (`?compare=`) is pushed when it opens and closed with `closeAddressPanel` from `platform/address-panel`, never `history.back()` or `router.replace`.
- At twice the text size a phone page doesn't scroll sideways: let a row of buttons wrap (`tests/browser/large-text.spec.ts`).
- Business settings show a sticky save bar only when dirty or after a failed save. If defaults are in use, state that once in History with a secondary Save defaults action.
- New booking places Block these dates instead below the dates as a ghost action with the Ban icon. Its footer contains Total and Create booking.
- Phone order headers keep one row: truncating title, visible Coupon label, more menu and close. Hide the decorative receipt icon.
- Phone chat headers use two rows: navigation, guest, information and actions first; status, channel/property and No reply needed second. Show one Needs you badge; the automation chip appears only while AI is paused or replying.
- Missing-information property names wrap on phones. Phone refund-method choices use one subtle five-option track.
- Staff bookings holds a booking in the hand (`src/components/admin/in-hand/`): New, Move, Add person, Book again and a break open a bar on the calendar's bottom edge, a sheet over the tab bar on a phone, and Day, Week and List show where it fits. Every empty place drawn is one Save accepts, because the calendar and the save ask the same rule on the server (`services/places`). The bar has one filled button; choices are plain words with an arrow, quiet while they are at their usual value.
- A place a finger or a pointer is on never moves or changes meaning, and what somebody else takes is given up with a word (`use-still.ts`). Closing the bar, another day and another view keep what was typed; the message after closing gives it back.
- Tapping a booking opens it in the same bar with its next step as the filled button. Everything else is in Move, Payment and More; “Open the full page” has the rest, with Reschedule on its When row and “Fix time, turnaround or status…” in ⋯.
- The form with every field stays behind the bar's ⋯ (“Another start time, or work already done…”) and opens at once for a time that is over. It keeps a tapped slot's time when the service changes.
- Guest counts use −/+ beside the number. Edit booking keeps Save changes in a footer below its scrolling fields.
- On a keyboard, N opens New booking or New appointment on the calendars, and Ctrl/⌘+Enter saves stay notes.

## Choosing a component

| Interaction | Component | Example |
| --- | --- | --- |
| Text or multiline entry | `Input` or `Textarea` | Service search and manual receipt copying |
| Single-choice dropdown | `SelectField` | Birthday month and day, finance forms |
| Custom option layouts | `Select` | Intake field requirements |
| On/off setting | `Switch` | Emailing a guest about a cancellation |
| Secondary settings or history | `Disclosure` | Calendar feed settings |
| Business status | `StatusBadge` with a semantic tone | Expiring customer credit |
| Loading feedback | `Spinner` with a localized label, or `aria-hidden` beside an existing status announcement | Booking verification |

Use the controls in `src/components/ui` for product forms. The required `static` check flags native dropdowns in app code, including JSX and React element factories. The tour scene menu opens inside the tour dialog. ReUI calendar navigation uses its own provider. When migrating a control, exercise keyboard operation, phone layout and both themes in its existing fixture.

In DOM tests, pass the visible combobox trigger and option label to `chooseOption` from `tests/support/select-field.ts`. This exercises the same selection path as the form.
