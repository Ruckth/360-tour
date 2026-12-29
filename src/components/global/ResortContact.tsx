import { createContext, useContext, useMemo, type ReactNode } from "react";
import { api } from "convex/_generated/api";
import { resortContactFrom, type ResortContact } from "@/lib/contact/resort-contact";
import type { ContactFacts } from "@/lib/server/contact-facts";
import { useQueryStatus } from "@/shared/convex/use-query-status";

const Context = createContext<ResortContact>(resortContactFrom(undefined));
const Initial = createContext<ContactFacts | null>(null);

/** How a guest reaches the resort: Settings, else today's values from the code. */
export const useResortContact = () => useContext(Context);

/** What the server read for the first HTML, for facts a component then follows live itself. */
export const useInitialContactFacts = () => useContext(Initial);

/**
 * Around every guest page. `initial` is what the server read for the first HTML, so nothing on the
 * page moves when Settings answers; a failed live read keeps it, never taking the page down.
 */
export function ResortContactProvider({ initial, children }: { initial?: ContactFacts | null; children: ReactNode }) {
  const live = useQueryStatus(api.settings.settings.publicProfile).data;
  const value = useMemo(() => resortContactFrom(live ?? initial), [live, initial]);
  return <Initial value={initial ?? null}><Context value={value}>{children}</Context></Initial>;
}
