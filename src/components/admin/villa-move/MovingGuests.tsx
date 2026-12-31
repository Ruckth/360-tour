import { useState } from "react";
import { Switch } from "@/components/ui/switch";
import type { BookingEditQuoteState } from "../booking-edit-price";

/**
 * A stay that moves to another villa: the guests on its register go along in the same save, unless staff say no. Then
 * the booking keeps its villa, as the server asks too. Only a number of guests is ever shown here.
 */
export function useMovingGuests(quote: BookingEditQuoteState) {
  const [move, setMove] = useState(true);
  const guests = quote.status === "ready" ? quote.quote.movingGuests ?? null : null;
  return { guests, move, setMove, blocked: guests !== null && (!move || !guests.allowed), args: guests && move ? { moveGuests: true } : {} };
}

const going = (count: number) => (count === 1 ? "1 guest goes" : `${count} guests go`);

export function MovingGuests({ id, moving: { guests, move, setMove, blocked }, villa, disabled }: { id: string; moving: ReturnType<typeof useMovingGuests>; villa: string; disabled?: boolean }) {
  if (!guests) return null;
  // Their register is closed to this person, so there is nothing to choose.
  if (!guests.allowed) return <p role="status" className="text-xs text-destructive">This stay’s guests are on the guest register of a villa you can’t open. Ask somebody who can to move it.</p>;
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="flex min-h-12 items-center justify-between gap-3 text-sm">
        <span>Move the registered guests too</span>
        <Switch id={id} checked={move} disabled={disabled} onCheckedChange={setMove} aria-describedby={`${id}-what`} />
      </label>
      <p id={`${id}-what`} aria-live="polite" className={blocked ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
        {blocked
          ? "Then remove them from the guest register first. A booking can’t change villa and leave its guests behind."
          : `${going(guests.count)} to ${villa}. Their details and document numbers stay as they are.${guests.registerThere ? "" : ` ${villa} keeps no guest register, so they can’t be opened or changed there.`}`}
      </p>
    </div>
  );
}

/** What the message to the guest is about, for "Tell the guest about …". */
export const newsOfMove = (villa: boolean, dates: boolean) => (villa ? dates ? "the new villa and dates" : "the new villa" : "the new dates");
