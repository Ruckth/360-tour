import { CirclePlay } from "lucide-react";
import { useState, type ComponentType } from "react";
import type { GuideId } from "convex/shared/guides";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { warmFrame } from "./frame-files";

type DialogProps = { guide: string; start?: number; onClose: () => void };
let loaded: ComponentType<DialogProps> | undefined;
/** The player, its guides and the locked frame all arrive when somebody first wants them: the page carries this button only. */
const load = () => import("./HowToDialog").then(({ default: Loaded }) => { loaded = Loaded; });
const warmUp = () => { void load().catch(() => undefined); };

/** Opens a page's guide at step 1: whoever presses it is on the page already. Not there while guides are switched off. */
export function HowTo({ guide }: { guide: GuideId }) {
  const { howTo } = useStaffAccess(), [state, setState] = useState<"closed" | "loading" | "open" | "failed">("closed");
  if (!howTo) return null;
  const open = (button: HTMLButtonElement) => {
    // Safari gives a pressed button no focus, and the window gives focus back to whoever had it.
    button.focus();
    if (loaded) { setState("open"); return; }
    setState("loading");
    load().then(() => setState("open"), () => setState("failed"));
  };
  const Loaded = state === "open" ? loaded : undefined;
  return (
    <>
      {state === "failed" ? <span role="alert" className="text-sm text-destructive">Couldn’t open the guide. Check the connection.</span> : null}
      <Button size="sm" variant="ghost" aria-haspopup="dialog" aria-busy={state === "loading" || undefined} onPointerEnter={({ pointerType }) => { void load().then(() => { if (pointerType === "mouse") warmFrame(guide); }, () => undefined); }} onFocus={warmUp} onClick={(event) => open(event.currentTarget)}>
        {state === "loading" ? <Spinner aria-hidden className="size-4" /> : <CirclePlay aria-hidden className="size-4" />}How to
      </Button>
      {Loaded ? <Loaded guide={guide} start={0} onClose={() => setState("closed")} /> : null}
    </>
  );
}
