import { useEffect, useRef, useState } from "react";
import { intoSight } from "./scene";

/* What the spa's and the hotel's calendar do around their bar. */

/** A second tap right after saving would land on whatever is under the button: for a moment it does nothing. */
const AFTER_SAVE_MS = 320;
/** Whether something was saved just now, and the way to say so. */
export function useJustSaved() {
  const [justSaved, setJustSaved] = useState(false);
  useEffect(() => {
    if (!justSaved) return;
    const timer = setTimeout(() => setJustSaved(false), AFTER_SAVE_MS);
    return () => clearTimeout(timer);
  }, [justSaved]);
  return [justSaved, setJustSaved] as const;
}

/** On a phone the bar covers part of the page, so the calendar (`card`) takes the screen above it and goes back after. */
export function useCardAboveBar(covered: boolean) {
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!covered || !window.matchMedia("(width < 48rem)").matches) return;
    const before = window.scrollY;
    // At once: a page that still glides moves what the next tap is meant for.
    card.current?.scrollIntoView({ block: "start", behavior: "instant" });
    return () => window.scrollTo({ top: before, behavior: "instant" });
  }, [covered]);
  return card;
}

/** Brings what was just saved, by its selector, into sight once it is there and the bar is gone. */
export function useLanding(bar: boolean, wholeOf: (there: HTMLElement) => HTMLElement = (there) => there) {
  const landing = useRef<string | null>(null);
  useEffect(() => {
    if (!landing.current || bar) return;
    const there = document.querySelector<HTMLElement>(landing.current);
    if (!there) return;
    landing.current = null;
    intoSight(wholeOf(there));
  });
  return (selector: string) => { landing.current = selector; };
}
