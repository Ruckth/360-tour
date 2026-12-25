import type { IntakeAnswers } from "convex/shared/intakeRules";
import { ConvexError } from "convex/values";
import { createContext, useContext, useRef, useState } from "react";
import { errorText } from "@/shared/format/errors";
import type { ToastAction } from "@/components/ui/toast";
import { useBookingMoved } from "../page/booking-moved";
import type { VisitData } from "../types";

/** What the page gives the step it shows: the place for its main button, and its notice with Undo. */
export type StepFrame = {
  /**
   * Where the main buttons go: the foot of the step's own card, or on a phone the dock above the tab bar.
   * Null until it is drawn, and for a step that is out of sight.
   */
  bar: HTMLElement | null;
  /** The card's own foot, for the quieter buttons beside the main ones. */
  aside: HTMLElement | null;
  notify: (message: string, action?: ToastAction) => void;
};
export const StepFrameContext = createContext<StepFrame>({ bar: null, aside: null, notify: () => {} });
export const useStepFrame = () => useContext(StepFrameContext);
/** Set around a step's body: a form drawn there puts its Save with the step's buttons. */
export const InStepContext = createContext(false);

/** The booking's own questions as typed here, over what the page showed when the typing began. */
type TypedAnswers = { revision: number; from: IntakeAnswers; answers: IntakeAnswers };

/** What a start keeps while the page moves from one step to the next, on this visit only. */
export type StartState = {
  typed: TypedAnswers | null;
  setTyped: (typed: TypedAnswers | null) => void;
  /** After a start that didn't go through: what was saved and what wasn't. */
  left: string;
  setLeft: (left: string) => void;
};
export const StartContext = createContext<StartState | null>(null);
export function useStartState(): StartState {
  const [typed, setTyped] = useState<TypedAnswers | null>(null);
  const [left, setLeft] = useState("");
  return useContext(StartContext) ?? { typed, setTyped, left, setLeft };
}

/** What a change on this visit sends, from the page as it is shown. */
export const changeOf = (visit: VisitData, operationKey: string, revision = visit.revision) =>
  ({ visit: visit.key, seen: { customerId: visit.customerId, booking: visit.booking, revision }, operationKey });
export const statusChangeOf = (visit: VisitData, operationKey: string, revision = visit.revision) =>
  ({ ...changeOf(visit, operationKey, revision), expectedAppointmentRevision: visit.appointmentRevision ?? 0 });

/**
 * One button press that saves. A double tap does nothing, and pressing again after a lost answer sends the
 * same operation key, so the server answers with what it saved instead of saving twice.
 */
export function useVisitAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = useRef(false);
  const keys = useRef(new Map<string, string>());
  const moved = useBookingMoved();
  async function run<T>(what: string, call: (operationKey: string) => Promise<T>): Promise<T | undefined> {
    if (running.current) return undefined;
    running.current = true;
    setBusy(true);
    setError("");
    const key = keys.current.get(what) ?? crypto.randomUUID();
    keys.current.set(what, key);
    try {
      const result = await call(key);
      keys.current.delete(what);
      return result;
    } catch (failure) {
      // Refused: the next press is a new change. A lost answer keeps its key.
      if (failure instanceof ConvexError) keys.current.delete(what);
      moved(failure);
      setError(errorText(failure, "Couldn’t save. Check the connection and try again."));
      return undefined;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { busy, error, run };
}
