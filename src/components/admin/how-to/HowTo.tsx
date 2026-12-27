import { CirclePlay } from "lucide-react";
import { useCallback, useRef, useState, type ComponentType, type RefObject } from "react";
import { guidesOn, type GuideId } from "convex/shared/guides/list";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { warmFrame } from "./frame-files";

type DialogProps = { guide: string; start?: number; onClose: () => void };
type MenuProps = { guides: GuideId[]; button: RefObject<HTMLButtonElement | null>; onClose: () => void; onPick: (guide: GuideId) => void };
let loaded: ComponentType<DialogProps> | undefined, loadedMenu: ComponentType<MenuProps> | undefined;
/** The player, its guides and the locked frame all arrive when somebody first wants them: the page carries this button only. */
const load = () => import("./HowToDialog").then(({ default: Loaded }) => { loaded = Loaded; });
const loadMenu = () => import("./HowToMenu").then(({ HowToMenu }) => { loadedMenu = HowToMenu; });
const warmUp = () => { void load().catch(() => undefined); };

/** A page's guides (shared/guides/list): nothing without one. */
export function HowTo({ page }: { page: string }) {
  const guides = guidesOn(page);
  return guides.length ? <HowToButton key={page} guides={guides} /> : null;
}

/**
 * One guide opens at step 1: whoever presses is on the page already. With more, the button opens a short list of their
 * names first. Not there while guides are switched off.
 */
export function HowToButton({ guides }: { guides: GuideId[] }) {
  const { howTo } = useStaffAccess(), [state, setState] = useState<"closed" | "loading" | "open" | "failed">("closed");
  const [guide, setGuide] = useState(guides[0]!), [listed, setListed] = useState(false), [, setArrived] = useState(false), pressed = useRef<HTMLButtonElement>(null);
  const unlist = useCallback(() => setListed(false), []);
  if (!howTo) return null;
  const several = guides.length > 1;
  const open = (id: GuideId) => {
    setGuide(id);
    if (loaded) { setState("open"); return; }
    setState("loading");
    load().then(() => setState("open"), () => setState("failed"));
  };
  const toggleList = () => {
    if (listed) { setListed(false); return; }
    setListed(true);
    loadMenu().then(() => setArrived(true), () => { setListed(false); setState("failed"); });
  };
  const Loaded = state === "open" ? loaded : undefined, Menu = several ? loadedMenu : undefined;
  return (
    <>
      {state === "failed" ? <span role="alert" className="text-sm text-destructive">Couldn’t open the guide. Check the connection, then reload the page.</span> : null}
      <Button ref={pressed} size="sm" variant="ghost" aria-haspopup={several ? "menu" : "dialog"} aria-expanded={several ? listed : undefined} aria-busy={state === "loading" || (listed && !Menu) || undefined}
        onPointerEnter={({ pointerType }) => { if (several) void loadMenu().catch(() => undefined); void load().then(() => { if (pointerType === "mouse") warmFrame(guides[0]); }, () => undefined); }}
        onFocus={() => { if (several) void loadMenu().catch(() => undefined); warmUp(); }}
        // Safari gives a pressed button no focus, and the window gives focus back to whoever had it.
        onClick={(event) => { event.currentTarget.focus(); if (several) toggleList(); else open(guides[0]!); }}>
        {state === "loading" ? <Spinner aria-hidden className="size-4" /> : <CirclePlay aria-hidden className="size-4" />}How to
      </Button>
      {Menu && listed ? <Menu guides={guides} button={pressed} onClose={unlist} onPick={open} /> : null}
      {Loaded ? <Loaded guide={guide} start={0} onClose={() => setState("closed")} /> : null}
    </>
  );
}
