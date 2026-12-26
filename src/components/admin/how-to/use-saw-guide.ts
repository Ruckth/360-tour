import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import { useCallback, useEffect, useRef } from "react";

/** What the reader did with a guide. */
export type GuideUse = { finished?: true; helped?: boolean; /** From 0. */ stuckAt?: number };

/** Counts a guide once, as it is closed: playing it never asks the server anything. A count that is lost is no loss. */
export function useSawGuide(guide: string) {
  const used = useMutation(api.settings.howTo.used), seen = useRef<GuideUse>(undefined);
  const send = useRef(() => undefined as void);
  useEffect(() => { send.current = () => { if (seen.current) void used({ guide, finished: false, ...seen.current }).catch(() => undefined); }; });
  useEffect(() => () => send.current(), []);
  /** Told as it happens; the first telling means it was opened. */
  return useCallback((use: GuideUse) => { seen.current = { ...seen.current, ...use }; }, []);
}
