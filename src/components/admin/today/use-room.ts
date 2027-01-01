import { useEffect, useRef } from "react";
import { useStoredState } from "@/lib/use-stored-state";

/** However long it was: never more than most of a phone. */
const MOST = 640;

/**
 * The height a part of Today took the last time on this device, kept free while its reads are out, so what stands
 * below it is not pushed from under a finger. `first`: the very first time. `rest`: it is drawn, and nothing is open in it.
 */
export function useRoom(part: string, first: number, { loading, rest }: { loading: boolean; rest: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [kept, keep] = useStoredState(`today-room-${part}`, String(first));
  const room = Math.min(MOST, Number(kept) || 0);
  useEffect(() => {
    const height = box.current?.offsetHeight;
    if (rest && height && height !== Number(kept)) keep(String(height));
  });
  return { box, room, style: loading ? { minHeight: room } : undefined };
}
