import type { NewBookingPrefill } from "@/components/admin/NewBookingDialog";
import { useState } from "react";
import type { AdminBooking } from "@/lib/admin/booking-types";
import type { HandVilla, Standing, StayPlace } from "@/lib/admin/in-hand/villas";
import type { HotelHand } from "./hotel-hand";
import { WithStay } from "./stay-load";
import { useSame } from "./use-still";

/** The bar on the hotel calendar's bottom edge, with whatever is in the hand. */
export function HotelBar({ held, villas, shown, standing, holdMinutes, onDay, onForm, onBlock, onWindow, onSavedIn }: {
  held: HotelHand;
  /** In the calendar's order; none while other days are read. */
  villas: readonly HandVilla[];
  /** The days on screen, and what stands there. */
  shown: { from: string; to: string };
  standing: readonly Standing[];
  holdMinutes: number | undefined;
  onDay: (day: string) => void;
  onForm: (prefill: NewBookingPrefill) => void;
  onBlock: (place: StayPlace | null) => void;
  /** The window of a stay with a price range. */
  onWindow: (booking: AdminBooking, place: Pick<StayPlace, "villaId" | "from" | "to">) => void;
  /** Saved in this villa: the calendar has to show it. */
  onSavedIn: (villaId: string) => void;
}) {
  const { hand, scene, close, take, tellLeft, saved, takeBack, told } = held;
  // It goes on with the villas it had while other days are read, and works its places out again only when they changed.
  const [kept, keep] = useState(villas);
  if (villas.length && villas !== kept) keep(villas);
  const active = useSame(kept.filter((one) => one.status === "active").map(({ _id, name, slug, status, pricePerNight, directDiscountPercent, currency, rangedPrice, maxGuests, deskExtraGuests }): HandVilla => ({ _id, name, slug, status, pricePerNight, directDiscountPercent, currency, rangedPrice, maxGuests, deskExtraGuests })));
  const there = useSame(standing);
  if (!hand) return null;
  const given = kept.length ? { villas: active, shown, standing: there } : undefined;
  return (
    <WithStay given={given} onClose={close}>
      {({ StayHand, MoveStayHand }, given) => hand.kind === "new" ? (
        <StayHand
          key={hand.id} start={hand} store={scene} given={given} holdMinutes={holdMinutes} onDay={onDay} onForm={onForm}
          onClose={(left) => { close(); tellLeft(left); }}
          onBlock={(left, place) => { close(); onBlock(place); tellLeft(left); }}
          onSaved={({ key, id, from, message, back }) => {
            if (back.at?.villaId) onSavedIn(back.at.villaId);
            saved({ id, from, message, undo: async () => {
              await takeBack(key);
              take({ kind: "new", back });
            } });
          }}
        />
      ) : (
        <MoveStayHand
          key={hand.id} start={hand} store={scene} given={given} onDay={onDay} onClose={close}
          onGone={(message) => { close(); told(message); }}
          onWindow={(place) => { close(); onWindow(hand.booking, place); }}
          onSaved={({ id, key, from, villaId, message, undo }) => {
            onSavedIn(villaId);
            saved({ id, from, message, undo: undo ? () => takeBack(key, hand.booking.checkIn) : undefined });
          }}
        />
      )}
    </WithStay>
  );
}
