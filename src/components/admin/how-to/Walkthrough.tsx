import { ArrowLeft, ArrowRight, Check, Hand, ListOrdered, MapPin, Maximize2, Pause, Play, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Guide, GuideLanguage, GuidePath, GuideScreen, GuideStep } from "convex/shared/guides/types";
import { Button } from "@/components/ui/button";
import { plain, shownOn, stepsOf } from "@/guides/words";
import { cn } from "@/lib/utils";
import { GuideFrame } from "./GuideFrame";
import { GUIDE_TEXT, PHONE_CARD, useScreenLanguage, type TextKey } from "./guide-text";
import { Directions, Sentence, useScreenWords } from "./GuideWords";
import { usePlayer } from "./player";
import { shotsOf } from "./share/shots";
import type { GuideUse } from "./use-saw-guide";

/** Watching goes on to the next step after a moment to read; practice sooner. */
const PAUSE = { watch: 1500, practise: 700 };

/**
 * With enough room the steps stand beside the screen and are the menu; the phone screen needs less of it than the
 * computer screen. `off` hides what the list replaces.
 */
const BESIDE = {
  phone: { grid: "@min-[36rem]:grid @min-[36rem]:grid-cols-[minmax(0,320px)_minmax(0,1fr)]", big: "@min-[36rem]:grid @min-[36rem]:grid-cols-2", frame: "@min-[36rem]:border-r", panel: "@min-[36rem]:border-t-0 @min-[36rem]:p-5", list: "@min-[36rem]:grid", off: "@min-[36rem]:hidden" },
  computer: { grid: "@min-[56rem]:grid @min-[56rem]:grid-cols-[minmax(0,1fr)_22rem]", big: "@min-[56rem]:grid @min-[56rem]:grid-cols-[minmax(0,1fr)_22rem]", frame: "@min-[56rem]:border-r", panel: "@min-[56rem]:border-t-0 @min-[56rem]:overflow-y-auto @min-[56rem]:p-5", list: "@min-[56rem]:grid", off: "@min-[56rem]:hidden" },
};

const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * One guide, played on the app's own screen: watch it step by step, or try it on sample data. Two shapes: a card in a
 * page or a chat, and `fill`, which takes the whole dialog it is in (on a phone the frame then has its true size).
 */
export function Walkthrough({ guide, language, screen, start: opensAt, from: opensOn, fill, narrow, waits, onExpand, onUse }: {
  guide: Guide; language: GuideLanguage; screen: GuideScreen;
  /** The step it opens on; without one it starts with the way to the page. */
  start?: number; /** Opens on the "what if" instead of the steps; `start` then counts in it. */ from?: "whatIf";
  fill?: boolean; /** The window is a phone's. */ narrow?: boolean;
  /** Another window lies over it: it stops there, and goes on after. */
  waits?: boolean;
  /** Opens the same guide larger, at this step. */
  onExpand?: (step: number | undefined, from?: "whatIf") => void;
  /** Told when it starts, when the last step is done, and what the reader says of it. */
  onUse?: (use: GuideUse) => void;
}) {
  // Another screen, or a new copy of this one, goes on at the step the reader was on.
  const [{ start, from }, setOpens] = useState({ start: opensAt, from: opensOn });
  const words = useScreenWords(), [dark] = useState(() => document.documentElement.classList.contains("dark"));
  const appLanguage = useScreenLanguage(), player = usePlayer({ guide, words: appLanguage, dark, screen }), { state, go: play, pause, resume } = player, { phase, practise } = state;
  const go = useCallback((next: number, options: { path: GuidePath; practise?: boolean }) => {
    setOpens({ start: options.path === "way" ? undefined : next, from: options.path === "whatIf" ? "whatIf" : undefined });
    play(next, options);
  }, [play]);
  const before = phase === "loading" || phase === "ready", index = before ? start ?? 0 : state.index;
  const first: GuidePath = from ?? (start === undefined ? "way" : "steps"), path = before ? first : state.path;
  /** The way to the page comes before step 1, and is not counted as a step. */
  const onWay = path === "way", main: GuidePath = path === "whatIf" ? "whatIf" : "steps", steps = stepsOf(guide, main, screen), way = stepsOf(guide, "way", screen)[0];
  const step = onWay ? way : steps[index] ?? steps[0], last = !onWay && index === steps.length - 1;
  const [playAll, setPlayAll] = useState(false), [list, setList] = useState(false), [help, setHelp] = useState<"" | "no" | "thanks">("");
  const card = useRef<HTMLDivElement>(null);
  const t = (key: TextKey) => GUIDE_TEXT[key][language];
  const finished = phase === "held" && last, portrait = screen === "phone", real = fill && narrow && portrait;
  // Taken on the guide's first screen, in the light colours.
  const picture = path === "steps" && !dark && screen === guide.screens[0] ? shotsOf(guide)[index]?.src : undefined;
  const beside = real ? undefined : BESIDE[screen];

  const begun = phase === "playing" || phase === "held", watched = finished && path === "steps";
  useEffect(() => { if (begun) onUse?.({}); }, [begun, onUse]);
  useEffect(() => { if (watched) onUse?.({ finished: true }); }, [watched, onUse]);

  // Asked for it, so it plays as soon as it is on the screen. With reduced motion it waits for Play.
  useEffect(() => {
    if (phase !== "ready" || waits || still()) return;
    const watch = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      watch.disconnect();
      go(start ?? 0, { path: first });
    }, { threshold: 0.3 });
    watch.observe(card.current!);
    return () => watch.disconnect();
  }, [phase, waits, go, start, first]);
  const stopped = useRef(false);
  useEffect(() => {
    if (waits && phase === "playing" && !practise) { stopped.current = true; pause(); }
    else if (!waits && stopped.current) { stopped.current = false; if (phase === "paused") resume(); }
  }, [waits, phase, practise, pause, resume]);
  useEffect(() => {
    if (phase !== "held" || last || waits || !(playAll || practise)) return;
    const timer = setTimeout(() => go(onWay ? 0 : index + 1, { path: main, practise }), practise ? PAUSE.practise : PAUSE.watch);
    return () => clearTimeout(timer);
  }, [phase, last, waits, playAll, practise, index, onWay, main, go]);

  const show = (next: number, options: { path?: GuidePath; practise?: boolean } = {}) => go(next, { path: main, practise, ...options });
  const expand = () => onExpand?.(onWay ? undefined : index, main === "whatIf" ? main : undefined);
  /** On a phone the card is too small to press in, so practice opens the big view. */
  const tryIt = () => (narrow && !fill && onExpand && !practise ? expand() : show(practise ? index : 0, { path: practise ? path : main, practise: !practise }));
  const showWay = () => show(0, { path: "way" }), forward = () => show(onWay ? 0 : index + 1);
  const move = step.moves[state.move], yours = phase === "yours" ? move : null;
  const arrow = onWay && yours?.on.role === "button" && typeof yours.on.name === "string" ? /^Show (.+) pages$/.exec(yours.on.name)?.[1] : undefined;
  const says = (item: GuideStep) => (item === way ? <Directions guide={guide} screen={screen} words={words} language={language} /> : <Sentence say={item.do} step={item} words={words} language={language} />);
  const more = phase === "broken" ? <p className="mt-1 text-sm text-destructive">{t("broken")}</p>
    : phase === "lost" ? <p className="mt-1 text-sm text-muted-foreground">{t("lost")}</p>
    : practise ? (
      <p className="mt-1 flex items-start gap-1.5 text-sm text-gold-text"><Hand aria-hidden className="mt-0.5 size-4 shrink-0" />{finished ? t("did")
        : yours ? <span>{t("turn")} {t(yours.act === "type" ? "type" : yours.act === "look" ? "find" : "press")} {arrow ? <>{t("arrow")} </> : null}<b>{arrow ?? (yours.act === "type" ? yours.text : shownOn(yours.on, words))}</b>{language === "en" ? "." : ""} {t("safe")}</span>
        : t("wait")}</p>
    ) : onWay ? (phase === "held" ? <p className="mt-1 text-sm text-muted-foreground">{t("here")}</p> : null)
    : step.why ? <p className="mt-1 text-pretty text-sm leading-relaxed text-muted-foreground"><Sentence say={step.why} step={step} words={words} language={language} /></p> : null;

  return (
    <div ref={card} lang={language} data-phase={phase} data-step={step.id} className={cn("@container flex w-full min-w-0 flex-col", fill && "min-h-0 flex-1 overflow-y-auto")}>
      <div className={cn(fill && "flex flex-1 flex-col", fill && phase !== "broken" && "min-h-0", fill ? beside?.big : beside?.grid)}>
        <div className={cn("border-border bg-muted", real ? "flex min-h-[18rem] flex-1" : "grid content-center justify-items-center p-2 @min-[36rem]:p-3", beside?.frame)}>
          <GuideFrame player={player} wants={[guide.id, appLanguage, path === "way" && "way"]} picture={picture} screen={screen} title={guide.title[language]} real={real} className={cn("w-full",
            !real && "border border-border shadow-sm", !real && (portrait ? "rounded-[1.6rem]" : "rounded-lg"),
            // As big as the window's height allows, less the dialog's own bars.
            !real && portrait && (fill ? "max-w-[min(100%,calc((100dvh-10rem)*0.573))]" : PHONE_CARD), fill && !portrait && "max-w-[min(100%,calc((100dvh-10rem)*1.684))]")} />
        </div>
        <div className={cn("flex min-h-0 min-w-0 flex-col gap-3 border-t border-border p-4", beside?.panel, real && "shrink-0 gap-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]")}>
          <p className="sr-only" role="status">{onWay ? t("way") : `${t("step")} ${index + 1} ${t("of")} ${steps.length}`}. {plain(step.do[language], step, words)}</p>
          <div className={cn(real ? "min-h-[5.5rem]" : "min-h-24", beside?.off)}>
            <p className="flex items-center gap-1 text-xs font-medium text-muted-foreground">{onWay ? <><MapPin aria-hidden className="size-3.5" />{t("way")}</> : <>{t("step")} {index + 1} {t("of")} {steps.length}</>}</p>
            <p className={cn("mt-1 text-pretty font-semibold", real ? "text-base leading-snug" : "text-lg leading-relaxed")}>{says(step)}</p>
            {more}
          </div>
          {beside ? (
            <ol className={cn("hidden", beside.list)} aria-label={t("list")}>
              {(main === "steps" ? [way, ...steps] : steps).map((item, at) => {
                const i = main === "steps" ? at - 1 : at, here = onWay ? -1 : index, isNow = i === here, did = i < here || (isNow && phase === "held");
                return (
                  <li key={item.id} className="relative grid grid-cols-[1.75rem_minmax(0,1fr)] gap-3 pb-5 last:pb-0">
                    {i < steps.length - 1 ? <span aria-hidden className={cn("absolute bottom-0 left-[.8125rem] top-7 w-0.5 rounded-full bg-border", did && "bg-emerald-600 dark:bg-emerald-400")} /> : null}
                    <button type="button" aria-label={i < 0 ? t("way") : `${t("step")} ${i + 1}`} aria-current={isNow ? "step" : undefined} disabled={phase === "loading" || phase === "broken"} onClick={() => (i < 0 ? showWay() : show(i))}
                      className={cn("relative grid size-7 place-items-center rounded-full border border-border bg-card text-xs font-semibold tabular-nums text-muted-foreground transition-colors after:absolute after:-inset-1.5 hover:border-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", isNow && "border-gold bg-gold text-navy", did && "border-transparent bg-emerald-700 text-white dark:bg-emerald-400 dark:text-black")}>
                      {did ? <Check aria-hidden className="size-3.5" /> : i < 0 ? <MapPin aria-hidden className="size-3.5" /> : i + 1}
                    </button>
                    <div className="min-w-0 pt-0.5">
                      <p className={cn("text-pretty transition-colors", isNow ? "text-lg font-semibold leading-snug" : "text-[.9375rem] leading-6 text-muted-foreground")}>{isNow ? says(item) : <Sentence quiet say={item.do} step={item} words={words} language={language} />}</p>
                      {isNow ? more : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          ) : null}
          <div className={cn("flex gap-1.5", beside?.off)} role="group" aria-label={t("list")}>
            {main === "steps" ? <button type="button" aria-label={t("way")} title={t("way")} aria-current={onWay ? "step" : undefined} disabled={phase === "loading" || phase === "broken"} onClick={showWay} className={cn("grid h-6 w-7 shrink-0 place-items-center rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", onWay && "text-gold-text")}><MapPin aria-hidden className="size-4" /></button> : null}
            {steps.map((item, i) => (
              <button key={item.id} type="button" aria-label={`${t("step")} ${i + 1}`} aria-current={!onWay && i === index ? "step" : undefined} disabled={phase === "loading" || phase === "broken"} onClick={() => show(i)} className="group/seg h-6 flex-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className={cn("block h-1.5 rounded-full bg-border transition-colors group-hover/seg:bg-muted-foreground/50", !onWay && (i < index || (i === index && phase === "held")) && "bg-emerald-600 dark:bg-emerald-400", !onWay && i === index && phase !== "held" && "bg-gold")} />
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {phase === "broken" ? <Button size="sm" onClick={player.retry}><RotateCcw aria-hidden className="size-4" />{t("reload")}</Button> : <>
              <Button size="sm" variant="ghost" className="px-2" aria-label={t("back")} title={t("back")} disabled={onWay || (index === 0 && main === "whatIf") || phase === "loading"} onClick={() => (index ? show(index - 1) : showWay())}><ArrowLeft aria-hidden className="size-4" /></Button>
              <Primary phase={phase} last={last} practise={practise} t={t} pause={pause} resume={resume} forward={forward} again={() => show(0)} play={() => show(index, { path })} />
              <Button size="sm" variant={finished && !practise ? "default" : "outline"} disabled={phase === "loading"} onClick={tryIt}>
                {practise ? <Play aria-hidden className="size-4" /> : <Hand aria-hidden className="size-4" />}{t(practise ? "watch" : "try")}
              </Button>
              {onExpand ? <Button size="sm" variant="ghost" className="ml-auto px-2" aria-label={t("big")} title={t("big")} onClick={() => { pause(); expand(); }}><Maximize2 aria-hidden className="size-4" /></Button> : null}
            </>}
          </div>
          {phase === "broken" || (real && !finished) ? null : <div className="flex flex-wrap items-center gap-x-1 gap-y-1 text-sm empty:hidden">
            {guide.whatIf ? <Button size="sm" variant="ghost" className="h-auto min-h-9 max-w-full shrink whitespace-normal px-2 text-left" disabled={phase === "loading"} onClick={() => show(0, { path: path === "whatIf" ? "steps" : "whatIf", practise: false })}>{path === "whatIf" ? <ArrowLeft aria-hidden className="size-4" /> : null}{path === "whatIf" ? t("main") : guide.whatIf.ask[language]}</Button> : null}
            {real ? null : <Button size="sm" variant="ghost" className={cn("px-2", beside?.off)} aria-expanded={list} onClick={() => setList(!list)}><ListOrdered aria-hidden className="size-4" />{t("list")}</Button>}
            {practise || real ? null : (
              <label className="flex min-h-9 cursor-pointer items-center gap-2 px-2 text-muted-foreground pointer-coarse:min-h-11">
                <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={playAll} onChange={(event) => { setPlayAll(event.target.checked); if (event.target.checked && phase === "held" && !last) forward(); }} />{t("all")}
              </label>
            )}
          </div>}
          {watched && onUse ? <DidItHelp steps={steps.length} state={help} t={t} answer={(helped) => { onUse({ helped }); setHelp(helped ? "thanks" : "no"); }} stuck={(stuckAt) => { onUse({ stuckAt }); setHelp("thanks"); }} /> : null}
        </div>
      </div>
      {(list && !real) || phase === "broken" ? <WrittenSteps guide={guide} path={main} language={language} screen={screen} className="border-t border-border px-4 py-3" /> : null}
    </div>
  );
}

function Primary({ phase, last, practise, t, pause, resume, forward, again, play }: {
  phase: string; last: boolean; practise: boolean; t: (key: TextKey) => string; pause: () => void; resume: () => void; forward: () => void; again: () => void; play: () => void;
}) {
  if (phase === "playing" && !practise) return <Button size="sm" onClick={pause}><Pause aria-hidden className="size-4" />{t("pause")}</Button>;
  if (phase === "paused") return <Button size="sm" onClick={resume}><Play aria-hidden className="size-4" />{t("play")}</Button>;
  if (phase === "held" && !last) return <Button size="sm" onClick={forward}>{t("next")}<ArrowRight aria-hidden className="size-4" /></Button>;
  if (phase === "held") return <Button size="sm" variant={practise ? "default" : "outline"} onClick={again}><RotateCcw aria-hidden className="size-4" />{t("again")}</Button>;
  if (phase === "lost") return <Button size="sm" onClick={play}><RotateCcw aria-hidden className="size-4" />{t("retry")}</Button>;
  return practise ? null : <Button size="sm" disabled={phase === "loading"} onClick={play}><Play aria-hidden className="size-4" />{t("play")}</Button>;
}

function DidItHelp({ steps, state, t, answer, stuck }: { steps: number; state: "" | "no" | "thanks"; t: (key: TextKey) => string; answer: (helped: boolean) => void; stuck: (at: number) => void }) {
  if (state === "thanks") return <p role="status" className="text-sm text-muted-foreground">{t("thanks")}</p>;
  return (
    <div data-help role="group" aria-label={t(state === "no" ? "where" : "help")} className="flex flex-wrap items-center gap-2 border-t border-border pt-3 text-sm">
      <span className="mr-1 font-medium">{t(state === "no" ? "where" : "help")}</span>
      {state === "no" ? Array.from({ length: steps }, (_, i) => <Button key={i} size="sm" variant="outline" className="min-w-9 px-2 tabular-nums" aria-label={`${t("step")} ${i + 1}`} onClick={() => stuck(i)}>{i + 1}</Button>)
        : <><Button size="sm" variant="outline" onClick={() => answer(true)}>{t("yes")}</Button><Button size="sm" variant="outline" onClick={() => answer(false)}>{t("no")}</Button></>}
    </div>
  );
}

/** Every step as text: what a reader gets without the frame, and what they can check quickly beside it. */
function WrittenSteps({ guide, path = "steps", language, screen, className, children }: { guide: Guide; path?: GuidePath; language: GuideLanguage; screen: GuideScreen; className?: string; children?: ReactNode }) {
  const words = useScreenWords();
  return (
    <ol lang={language} className={cn("grid gap-2 text-sm", className)}>
      {path === "steps" ? <li className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-1.5"><MapPin aria-label={GUIDE_TEXT.way[language]} className="mt-1 size-4 text-muted-foreground" /><Directions guide={guide} screen={screen} words={words} language={language} /></li> : null}
      {stepsOf(guide, path, screen).map((item, i) => (
        <li key={item.id} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-1.5">
          <span className="font-semibold tabular-nums text-muted-foreground">{i + 1}.</span>
          <span className="leading-relaxed"><Sentence say={item.do} step={item} words={words} language={language} />{item.why ? <span className="text-muted-foreground"> <Sentence say={item.why} step={item} words={words} language={language} /></span> : null}</span>
        </li>
      ))}
      {children}
    </ol>
  );
}
