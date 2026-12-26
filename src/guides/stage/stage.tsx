import type { Guide, GuidePath } from "convex/shared/guides/types";
import { ConvexProvider } from "convex/react";
import { Component, useSyncExternalStore, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { IntlProvider, type AbstractIntlMessages } from "use-intl";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { AdminBranchProvider } from "@/components/admin/branch/branch-context";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { UnsavedChangesBlocker } from "@/hooks/use-unsaved-guard";
import { Cancelled } from "../engine/clock";
import { Driver } from "../engine/driver";
import { Overlay } from "../engine/overlay";
import type { FromStage, Load, ToStage } from "../engine/protocol";
import { setClock, stores } from "../engine/stage-window";
import { SCENES } from "../scenes";
import { sampleStaff } from "../sample/resort";
import type { Scene, SceneMaker } from "../scenes/scene";
import { stepsOf, wordsFrom, type Words } from "../words";
import { openPath, usePathname } from "./nav-shim";

/** Where the way starts: a page every signed-in person knows. */
const HOME = "/admin/today";
/** Each screen's message files, by name and language; only the ones a scene names are fetched. */
const MESSAGES = import.meta.glob<{ default: AbstractIntlMessages }>(["../../../messages/commerce/en.json", "../../../messages/commerce/th.json"]);
async function messagesFor(files: readonly string[], language: string) {
  const all = await Promise.all(files.map((file) => MESSAGES[`../../../messages/${file}/${language}.json`]!()));
  return Object.assign({}, ...all.map((each) => each.default)) as AbstractIntlMessages;
}

type Loaded = { load: Load; makeScene: SceneMaker; messages: AbstractIntlMessages; words: Words };
type Shown = { scene: Scene; key: number; Around: ((props: { children: ReactNode }) => ReactNode) | null };
let loaded: Loaded | null = null, shown: Shown | null = null, run = 0, version = 0;
/** The first thing the app's own screen complained about: a check fails on it even when every step works. */
let complaint = "";
const listeners = new Set<() => void>();
const redraw = () => { version++; listeners.forEach((listener) => listener()); };

type Reply = FromStage extends infer Each ? (Each extends { type: string } ? Omit<Each, "guideStage" | "run"> : never) : never;
// The page around the frame has an address the frame may not know; it only ever gets step numbers and boxes.
const say = (message: Reply) => parent.postMessage({ guideStage: true, run, ...message }, "*");

/** A scene that is missing sample data stops with the reason, not with a blank frame. */
class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  override componentDidCatch(problem: Error) { complaint ||= problem.message; say({ type: "broken", index: 0, problem: problem.message }); }
  override render() { return this.state.failed ? null : this.props.children; }
}

function Page({ scene }: { scene: Scene }) {
  const page = scene.pages[usePathname()];
  return page ? <main className="flex min-h-dvh flex-col bg-background text-foreground">{page}</main>
    : <div className="p-5"><SkeletonRows label="Today" rows={5} /></div>;
}

function Stage() {
  useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => version);
  if (!shown || !loaded) return null;
  const { scene, key, Around } = shown, { load, messages } = loaded;
  return (
    <Guard key={key}>
      <IntlProvider locale={load.words} timeZone="Asia/Bangkok" messages={messages} onError={(error) => { complaint ||= error.message; }}>
        <ConvexProvider client={scene.client}>
          <ConfirmProvider>
            <StaffAccessProvider access={sampleStaff(scene.role)}>
              <AdminBranchProvider>
                <UnsavedChangesBlocker />
                {Around ? <Around><Page scene={scene} /></Around> : <Page scene={scene} />}
              </AdminBranchProvider>
            </StaffAccessProvider>
          </ConfirmProvider>
        </ConvexProvider>
      </IntlProvider>
    </Guard>
  );
}

export function startStage() {
  const overlay = new Overlay();
  const driver = new Driver(overlay, {
    words: (name, starts) => loaded!.words(name, starts),
    aim: (box, around, move) => say({ type: "aim", box, around, move }),
  });
  createRoot(document.getElementById("root")!).render(<Stage />);

  async function load(next: Load) {
    const scene = SCENES[next.guide.scene];
    if (!scene) throw new Error(`No sample screen called ${next.guide.scene}`);
    const [makeScene, messages] = await Promise.all([scene.load(), messagesFor(scene.texts, next.words)]);
    loaded = { load: next, makeScene, messages, words: wordsFrom(next.words, messages) };
  }

  /** A new copy of the screen: the sample data, the storage and the clock all start over. */
  async function open(path: GuidePath, turn = run) {
    driver.stop();
    // The menu is only fetched for guides whose reader asks for the way.
    const Around = path === "way" ? (await import("./way")).Way : null;
    if (turn !== run) throw new Cancelled();
    stores.local.clear();
    stores.session.clear();
    setClock();
    complaint = "";
    const { load: { dark, screen, words }, makeScene } = loaded!, scene = makeScene();
    openPath(Around ? HOME : scene.start);
    document.documentElement.lang = words;
    document.documentElement.classList.toggle("dark", dark);
    shown = { scene, Around, key: (shown?.key ?? 0) + 1 };
    flushSync(redraw);
    scrollTo({ top: 0, behavior: "instant" });
    overlay.screen(screen);
  }

  const hidden = (on: boolean) => { document.body.style.opacity = on ? "0" : ""; };
  let asked = false;
  /** Runs one request; whatever goes wrong is told to the page, unless a newer request took over. */
  async function answer(index: number, work: () => Promise<void>) {
    asked = false;
    try { await work(); } catch (problem) {
      if (problem instanceof Cancelled) return;
      hidden(false);
      say({ type: "broken", index, problem: (problem as Error).message, ...(asked ? {} : { early: true as const }) });
    }
  }
  const steps = (path: GuidePath) => stepsOf(loaded!.load.guide as Guide, path, loaded!.load.screen);
  /** Any step can start on its own: a new copy of the screen, with the earlier steps done out of sight. */
  async function stepAt({ path, index, fresh }: { path: GuidePath; index: number; fresh: boolean }) {
    if (fresh) {
      await open(path);
      if (index) {
        hidden(true);
        await driver.skip(steps(path).slice(0, index));
        hidden(false);
      }
    }
    return steps(path)[index];
  }

  addEventListener("message", ({ source, data }: MessageEvent<ToStage>) => {
    if (source !== parent) return;
    if (data.type === "camera") overlay.scale(data.scale);
    else if (data.type === "pause") driver.clock.pause();
    else if (data.type === "resume") driver.clock.resume();
    else if (data.type === "load") {
      const started = performance.now();
      run = data.run;
      hidden(false);
      void answer(0, async () => {
        await load(data);
        await open("steps", data.run);
        // Two frames: the screen is drawn, and its first answers with it.
        await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
        if (run === data.run) say({ type: "ready", ms: performance.now() - started });
      });
    } else if (data.run !== run || !shown) return;
    // Asked for something new: a pause of what came before is over.
    else if (driver.clock.resume(), data.type === "check") void answer(0, async () => {
      const started = performance.now();
      let ok = true;
      await open(data.path);
      hidden(false);
      await driver.check(steps(data.path), ({ id }, problem) => {
        ok &&= !problem;
        say({ type: "line", line: { ok: !problem, id, problem } });
      });
      if (complaint) { ok = false; say({ type: "line", line: { ok: false, id: "screen", problem: complaint } }); }
      say({ type: "checked", ok, ms: performance.now() - started });
    });
    else void answer(data.index, async () => {
      const step = await stepAt(data);
      if (data.type === "play") await driver.play(step, data.path === "way" ? 1.5 : 1);
      else if (data.type === "pose") await driver.pose(step);
      else await driver.practise(step, (move) => { asked = true; say({ type: "asked", index: data.index, move }); });
      say({ type: "done", index: data.index });
    });
  });
  say({ type: "boot" });
}
