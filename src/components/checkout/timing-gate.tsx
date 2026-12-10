import { useSearchParams } from "@/platform/navigation";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { CheckoutBackend } from "./backend";

type TimingModule = typeof import("./timing");
type Timer = TimingModule["timedActions"];

const ActionTiming = createContext<Timer | null>(null);

/** The same writes, each timed from call to answer while this tab opted in (useCheckoutTiming). */
export function useTimedActions<T extends object>(actions: T, prefix = ""): T {
  const time = useContext(ActionTiming);
  return useMemo(() => (time ? time(actions, prefix) : actions), [time, actions, prefix]);
}

const SESSION_KEY = "checkout-timing-on";

/**
 * Whether timing is on in this tab. ?timing=1 turns it on until the tab closes (or ?timing=0), so
 * it survives checkout's own navigation (a new order, its receipt, payment) that drops the query.
 */
export function timingOptIn(param: string | null): boolean {
  if (typeof window === "undefined") return param === "1";
  try {
    if (param === "1") window.sessionStorage.setItem(SESSION_KEY, "1");
    else if (param === "0") window.sessionStorage.removeItem(SESSION_KEY);
    return param === "1" || window.sessionStorage.getItem(SESSION_KEY) === "1";
  } catch {
    // Storage blocked: only the URL turns it on.
    return param === "1";
  }
}

/**
 * The checkout backend, timed when this tab opted in with ?timing=1 (staff pages only), and the
 * readout to show; `timed` wraps the page so its checkout writes are timed too. Off, it costs one
 * URL and one session-storage read: the timing code is a separate chunk loaded only when asked for.
 */
export function useCheckoutTiming(backend: CheckoutBackend): { backend: CheckoutBackend; readout: ReactNode; timed: (page: ReactNode) => ReactNode } {
  const param = useSearchParams().get("timing");
  const on = useMemo(() => timingOptIn(param), [param]);
  const [timing, setTiming] = useState<TimingModule | null>(null);
  useEffect(() => {
    if (on && !timing) void import("./timing").then(setTiming);
  }, [on, timing]);
  const active = on ? timing : null;
  const timed = useMemo(() => (active ? active.withTiming(backend) : backend), [active, backend]);
  const timer = active ? active.timedActions : null;
  return {
    backend: timed,
    readout: active ? <active.TimingReadout /> : null,
    timed: (page) => <ActionTiming.Provider value={timer}>{page}</ActionTiming.Provider>,
  };
}
