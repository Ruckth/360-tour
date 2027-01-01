import { useEffect, useState, type ReactNode } from "react";
import LoadFailed from "@/components/admin/customer-visit/load/lazy-part";
import { loadPart } from "@/components/admin/customer-visit/load/load-part";
import { Spinner } from "@/components/ui/spinner";
import { useHandScene, type SceneStore } from "./scene";

/*
 * What a calendar draws for a booking in the hand, in one file that loads when somebody starts or opens a booking.
 * Not with React's lazy(): that keeps a part that has arrived hidden for up to 0.3 s, and each of these would wait.
 */

const BAR_BOX = "grid min-h-28 shrink-0 place-items-center border-t border-border px-4 max-md:fixed max-md:inset-x-0 max-md:bottom-[var(--admin-tab-bar,0px)] max-md:z-30 max-md:bg-card";

/** The value, or the last there was while there is none. */
function useLast<Value extends object>(value: Value | undefined) {
  const [last, setLast] = useState(value);
  if (value && value !== last) setLast(value);
  return value ?? last;
}

export function handLoader<Hand>(file: () => Promise<Hand>) {
  let hand: Hand | undefined, coming: Promise<Hand> | undefined;
  const load = () => coming ??= loadPart(file).then((parts) => hand = parts, (error: unknown) => {
    coming = undefined;
    throw error;
  });
  return {
    /** Its code is on the way before the button is let go. A failure is told by `WithHand`. */
    wantHand: () => void load().catch(() => {}),

    /**
     * The bar in its place. One that doesn't arrive says so there, with Try again; the calendar goes on. `given`: what it needs
     * of the calendar, undefined while another day is read: then it keeps the last, so nothing typed in it is lost.
     */
    WithHand: function WithHand<Given extends object>({ given, onClose, children }: { given: Given | undefined; onClose: () => void; children: (hand: Hand, given: Given) => ReactNode }) {
      const last = useLast(given);
      const [parts, setParts] = useState(() => hand), [tries, setTries] = useState(0), [failed, setFailed] = useState(false);
      useEffect(() => {
        if (parts) return;
        let gone = false;
        load().then((arrived) => { if (!gone) setParts(() => arrived); }, () => { if (!gone) setFailed(true); });
        return () => { gone = true; };
      }, [parts, tries]);
      if (!last) return null;
      if (parts) return children(parts, last);
      return (
        <div className={BAR_BOX}>
          {failed ? <LoadFailed retry={() => { setFailed(false); setTries(tries + 1); }} retried={tries > 0} close={onClose} /> : <Spinner label="Opening" />}
        </div>
      );
    },

    /** What the calendar draws for a booking in the hand; until the bar has said where it fits, `before`. */
    WhenHeld: function WhenHeld({ store, before = null, children }: { store: Pick<SceneStore<object>, "get" | "subscribe">; before?: ReactNode; children: (hand: Hand) => ReactNode }) {
      // The bar itself said so, so its file is here.
      return useHandScene(store) && hand ? children(hand) : before;
    },

    /** Something small of the same file outside the bar. Until it is here, or when it doesn't come, there is `before`: what is around it goes on. */
    WhenHere: function WhenHere({ before = null, children }: { before?: ReactNode; children: (hand: Hand) => ReactNode }) {
      const [parts, setParts] = useState(() => hand);
      useEffect(() => {
        if (parts) return;
        let gone = false;
        load().then((arrived) => { if (!gone) setParts(() => arrived); }, () => {});
        return () => { gone = true; };
      }, [parts]);
      return parts ? children(parts) : before;
    },
  };
}
