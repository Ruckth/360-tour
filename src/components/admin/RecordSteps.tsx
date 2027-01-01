import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect } from "react";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { DISCARD_CHANGES, hasDirtyUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { shortcutKey } from "@/lib/keyboard";

/** The record before and after this one in a list's order, or nothing where the list ends. */
export function around(ids: readonly string[], id: string | null | undefined) {
  const at = id ? ids.indexOf(id) : -1;
  return { previous: at > 0 ? ids[at - 1] : undefined, next: at < 0 ? undefined : ids[at + 1] };
}

/**
 * Two arrows in an open record's header that step through the list behind it, also with [ and ] (378).
 * Typed work is asked about first; the keys do nothing while typing or under another window.
 */
export function RecordSteps({ what, onPrevious, onNext }: { what: string; onPrevious?: () => void; onNext?: () => void }) {
  const confirm = useConfirm();
  const step = useCallback(async (go: (() => void) | undefined) => {
    if (!go || (hasDirtyUnsavedGuard() && !(await confirm(DISCARD_CHANGES)))) return;
    go();
  }, [confirm]);
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const key = shortcutKey({ key: event.key, target: event.target as HTMLElement | null, metaKey: event.metaKey, ctrlKey: event.ctrlKey, defaultPrevented: event.defaultPrevented }, ["[", "]"]);
      // The record's own window is the one dialog; anything more is on top of it.
      if (!key || event.repeat || document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="menu"]').length > 1) return;
      event.preventDefault();
      void step(key === "[" ? onPrevious : onNext);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [step, onPrevious, onNext]);
  const arrow = "size-11 text-muted-foreground pointer-fine:size-9";
  return (
    <div className="flex shrink-0 items-center">
      <Button type="button" variant="ghost" size="icon" className={arrow} aria-label={`Previous ${what}`} aria-keyshortcuts="[" title={`Previous ${what} · [`} disabled={!onPrevious} onClick={() => void step(onPrevious)}><ChevronLeft aria-hidden className="size-4" /></Button>
      <Button type="button" variant="ghost" size="icon" className={arrow} aria-label={`Next ${what}`} aria-keyshortcuts="]" title={`Next ${what} · ]`} disabled={!onNext} onClick={() => void step(onNext)}><ChevronRight aria-hidden className="size-4" /></Button>
    </div>
  );
}
