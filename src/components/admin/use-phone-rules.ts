import { useEffect, useMemo, useState } from "react";
import { loadPart } from "@/components/admin/customer-visit/load/load-part";
import { oddPhone, type PhoneRules } from "@/lib/admin/parties";

/** For `partiesOf`: the full phone rules, once a number on the calendar needs them; until then (or offline) it joins only its like. */
export function usePhoneRules(rows: readonly { guestPhone: string }[] | undefined) {
  const needed = useMemo(() => rows?.some((row) => oddPhone(row.guestPhone)) ?? false, [rows]);
  const [rules, setRules] = useState<PhoneRules>();
  useEffect(() => {
    if (!needed) return;
    let live = true;
    void loadPart(() => import("convex/shared/phone")).then((phone) => { if (live) setRules(() => phone.normalizeGuestPhone); }, () => undefined);
    return () => { live = false; };
  }, [needed]);
  return rules;
}
