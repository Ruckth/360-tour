import { createContext } from "react";

/** The page tells the list beside it which visit it shows: an address needn't name one. */
export const OpenVisitContext = createContext<(visit: string | undefined) => void>(() => {});
