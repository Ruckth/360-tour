import { handLoader } from "./loader";

/** The same for a stay on the hotel calendar: the bar and the empty nights. */
export const { wantHand: wantStay, WithHand: WithStay, WhenHeld: WhenStay, WhenHere: WhenStayHere } = handLoader(() => import("./stay-chunk"));
