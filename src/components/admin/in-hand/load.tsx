import { handLoader } from "./loader";

/** The massage bar, the empty places and the week above them. */
export const { wantHand, WithHand, WhenHeld, WhenHere } = handLoader(() => import("./chunk"));
