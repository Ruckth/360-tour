import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { useStepFrame } from "./frame";

/**
 * A step's buttons. `children` are the main ones, the last of them the step's own: at the foot of the step's
 * card, or docked at the foot of a phone. `secondary` stays at the card's foot, beside them when there is room.
 */
export default function StepActions({ children, secondary, error }: { children?: ReactNode; secondary?: ReactNode; error?: string }) {
  const { bar, aside } = useStepFrame();
  return (
    <>
      {bar && (children || error) ? createPortal(<>{error ? <p role="alert" className="order-first w-full text-sm text-destructive">{error}</p> : null}{children}</>, bar) : null}
      {aside && secondary ? createPortal(secondary, aside) : null}
    </>
  );
}
