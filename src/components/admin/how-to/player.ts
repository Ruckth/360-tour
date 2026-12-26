import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { GuidePath } from "convex/shared/guides/types";
import type { Box, FromStage, Load, ToStage } from "@/guides/engine/protocol";

type Phase = "loading" | "ready" | "playing" | "paused" | "held" | "yours" | "lost" | "broken";
type PlayerState = {
  phase: Phase; path: GuidePath; index: number; practise: boolean; move: number; box: Box | null; around: Box | null;
  /** The last step the frame finished on this copy of the screen; the next one can carry on from it. */
  at: { path: GuidePath; index: number } | null;
  /** What was loaded when this was true. */
  of: string;
};
const START: PlayerState = { phase: "loading", path: "steps", index: 0, practise: false, move: 0, box: null, around: null, at: null, of: "" };
type Omitted<Each> = Each extends { run: number } ? Omit<Each, "run"> : Each;
/** After this long the reader gets the steps as text. A frame that still arrives takes over. */
const TOO_LONG = 10_000;

/** One locked frame and what it is doing. Every request carries a run number, so an answer to an old one is dropped. */
export function usePlayer(load: Load) {
  const frame = useRef<HTMLIFrameElement>(null), run = useRef(0), booted = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const [kept, change] = useReducer((old: PlayerState, next: Partial<PlayerState> | ((old: PlayerState) => Partial<PlayerState>)) => ({ ...old, ...(typeof next === "function" ? next(old) : next) }), START);
  const { guide, words, dark, screen } = load, key = [guide.id, words, dark, screen, attempt].join();
  // Another guide has its own steps: what the last one was doing does not carry over, not even for one render.
  const state = kept.of === key ? kept : START;
  const now = useRef(state);
  useEffect(() => { now.current = state; });

  const tell = useCallback((message: Omitted<ToStage>) => {
    // The frame has no origin to name. It gets the guide and step numbers, never anything of the person's.
    frame.current?.contentWindow?.postMessage({ run: run.current, ...message }, "*");
  }, []);
  const open = useCallback(() => {
    change({ ...START, of: key });
    if (!booted.current) return;
    run.current++;
    tell({ type: "load", guide, words, dark, screen });
  }, [tell, key, guide, words, dark, screen]);
  const opener = useRef(open);
  useEffect(() => { opener.current = open; open(); }, [open]);

  useEffect(() => {
    const hear = ({ source, data }: MessageEvent<FromStage>) => {
      if (!source || source !== frame.current?.contentWindow || !data?.guideStage) return;
      if (data.type === "boot") { booted.current = true; opener.current(); return; }
      if (data.run !== run.current) return;
      if (data.type === "ready") change({ phase: "ready" });
      else if (data.type === "aim") change({ box: data.box, around: data.around, move: data.move });
      else if (data.type === "done") change((old) => ({ phase: "held", at: { path: old.path, index: data.index } }));
      else if (data.type === "asked") change({ phase: "yours", move: data.move });
      else if (data.type === "broken") {
        console.warn("How-to guide stopped:", data.problem);
        change((old) => ({ phase: old.practise && !data.early ? "lost" : "broken", at: null }));
      }
    };
    addEventListener("message", hear);
    return () => removeEventListener("message", hear);
  }, []);

  // A frame that never answers (no connection, an old browser) must not leave an empty box: the steps show as text.
  useEffect(() => {
    if (state.phase !== "loading") return;
    const timer = setTimeout(() => change({ ...START, of: key, phase: "broken" }), TOO_LONG);
    return () => clearTimeout(timer);
  }, [state.phase, key]);

  const go = useCallback((index: number, { path = now.current.path, practise = false }: { path?: GuidePath; practise?: boolean } = {}) => {
    const { at, phase } = now.current;
    const carriesOn = phase === "held" && at?.path === path && at.index === index - 1 && index > 0;
    change({ phase: "playing", path, index, practise, move: 0, at: null, ...(carriesOn ? {} : { box: null, around: null }) });
    tell({ type: practise ? "practise" : "play", path, index, fresh: !carriesOn });
  }, [tell]);
  const pause = useCallback(() => { if (now.current.phase !== "playing") return; tell({ type: "pause" }); change({ phase: "paused" }); }, [tell]);
  const resume = useCallback(() => { tell({ type: "resume" }); change({ phase: "playing" }); }, [tell]);
  /** A new frame, for one that stopped or never came. */
  const retry = useCallback(() => { booted.current = false; setAttempt((times) => times + 1); }, []);
  return { frame, frameKey: attempt, state, tell, go, pause, resume, retry };
}
export type Player = ReturnType<typeof usePlayer>;
