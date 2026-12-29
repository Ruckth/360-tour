import { createContext, useContext, useMemo, type ReactNode } from "react";
import { api } from "convex/_generated/api";
import { resortContactFrom, type ContactSettings, type ResortContact } from "@/lib/contact/resort-contact";
import { useQueryStatus } from "@/shared/convex/use-query-status";

const Context = createContext<ResortContact>(resortContactFrom(undefined));

/** How a guest reaches the resort: Settings, else today's values from the code. */
export const useResortContact = () => useContext(Context);

/**
 * Around every guest page. `initial` is what the server read for the first HTML, so nothing on the
 * page moves when Settings answers; a failed live read keeps it, never taking the page down.
 */
export function ResortContactProvider({ initial, children }: { initial?: ContactSettings | null; children: ReactNode }) {
  const live = useQueryStatus(api.settings.settings.publicProfile).data;
  const value = useMemo(() => resortContactFrom(live ?? initial), [live, initial]);
  return <Context value={value}>{children}</Context>;
}
