import type { AppHref } from "@/platform/href";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useResortBusinessDate } from "@/shared/format/dates";
import { clearOrigin, readOrigin, saveOrigin } from "./customer-ui";

/**
 * Remembers this list as the place a profile was opened from, and on coming back (breadcrumb or
 * browser Back) focuses the row that was opened. If that row has gone (resolved, paid), focus the row
 * now in its place, or `fallback` (the list or its heading) when none is left.
 *
 * Rows mark themselves with `data-return-id` (an opaque Convex id) and their main link with
 * `data-return-focus`; the returned `onClickCapture` records the one chosen.
 */
export function useListReturn({ href, label, ids, container, fallback }: {
  href: AppHref; label: string; ids: readonly string[] | undefined;
  container: RefObject<HTMLElement | null>; fallback: RefObject<HTMLElement | null>;
}) {
  const owner = useStaffAccess().email ?? "";
  const today = useResortBusinessDate();
  const [back] = useState(() => readOrigin(owner, today));
  const restored = useRef(false);
  const latest = useRef(ids);
  useEffect(() => { latest.current = ids; });

  useEffect(() => {
    if (restored.current || ids === undefined || back?.href !== href || back.owner !== owner || back.today !== today || !back.row) return;
    restored.current = true;
    clearOrigin(back);
    const target = ids.includes(back.row) ? back.row : ids[Math.min(back.index, ids.length - 1)];
    const row = target ? [...(container.current?.querySelectorAll<HTMLElement>("[data-return-id]") ?? [])]
      .find(element => element.dataset.returnId === target)?.querySelector<HTMLElement>("[data-return-focus]") : null;
    const focus = row ?? fallback.current;
    focus?.focus({ preventScroll: true });
    focus?.scrollIntoView?.({ block: "center" });
  }, [ids, back, owner, today, href, container, fallback]);

  /** Remembers `id` as the row this list's next profile was opened from. */
  function remember(id: string, target = `/admin/customers/${id}`) {
    saveOrigin({ owner, today, href, label, row: id, index: Math.max(0, latest.current?.indexOf(id) ?? 0), target });
  }

  return {
    remember,
    onClickCapture(event: React.MouseEvent) {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      // A row's quick-view link opens the panel, not the profile: nothing to remember yet.
      const link = (event.target as Element).closest<HTMLAnchorElement>("a[data-return-focus]:not([data-quick-view]), a[data-return-link]:not([data-quick-view])");
      const id = link?.closest<HTMLElement>("[data-return-id]")?.dataset.returnId;
      if (!link || !id) return;
      remember(id, link.pathname);
    },
  };
}
