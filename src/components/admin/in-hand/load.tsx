import { useEffect, useState, type ReactNode } from "react";
import LoadFailed from "@/components/admin/customer-visit/load/lazy-part";
import { loadPart } from "@/components/admin/customer-visit/load/load-part";
import { Spinner } from "@/components/ui/spinner";
import { useHandScene, type HandSceneStore } from "./scene";

/*
 * The bar, the empty places and the week above them, in one file that loads when somebody starts or opens a booking.
 * Not with React's lazy(): that keeps a part that has arrived hidden for up to 0.3 s, and each of these would wait.
 */

type Hand = typeof import("./chunk");
let hand: Hand | undefined, coming: Promise<Hand> | undefined;
const load = () => coming ??= loadPart(() => import("./chunk")).then((parts) => hand = parts, (error: unknown) => {
  coming = undefined;
  throw error;
});
/** Its code is on the way before the button is let go. A failure is told by `WithHand`. */
export const wantHand = () => void load().catch(() => {});

const BAR_BOX = "grid min-h-28 shrink-0 place-items-center border-t border-border px-4 max-md:fixed max-md:inset-x-0 max-md:bottom-[var(--admin-tab-bar,0px)] max-md:z-30 max-md:bg-card";

/**
 * The bar in its place. One that doesn't arrive says so there, with Try again; the calendar goes on. `given`: what it needs
 * of the calendar, undefined while another day is read: then it keeps the last, so nothing typed in it is lost.
 */
export function WithHand<Given extends object>({ given, onClose, children }: { given: Given | undefined; onClose: () => void; children: (hand: Hand, given: Given) => ReactNode }) {
  const last = useLast(given);
  const [parts, setParts] = useState(hand), [tries, setTries] = useState(0), [failed, setFailed] = useState(false);
  useEffect(() => {
    if (parts) return;
    let gone = false;
    load().then((arrived) => { if (!gone) setParts(arrived); }, () => { if (!gone) setFailed(true); });
    return () => { gone = true; };
  }, [parts, tries]);
  if (!last) return null;
  if (parts) return children(parts, last);
  return (
    <div className={BAR_BOX}>
      {failed ? <LoadFailed retry={() => { setFailed(false); setTries(tries + 1); }} retried={tries > 0} close={onClose} /> : <Spinner label="Opening" />}
    </div>
  );
}

/** The value, or the last there was while there is none. */
function useLast<Value extends object>(value: Value | undefined) {
  const [last, setLast] = useState(value);
  if (value && value !== last) setLast(value);
  return value ?? last;
}

/** What the calendar draws for a booking in the hand; until the bar has said where it fits, `before`. */
export function WhenHeld({ store, before = null, children }: { store: HandSceneStore; before?: ReactNode; children: (hand: Hand) => ReactNode }) {
  // The bar itself said so, so its file is here.
  return useHandScene(store) && hand ? children(hand) : before;
}
