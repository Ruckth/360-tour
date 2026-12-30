import { useConvex } from "convex/react";
import { useEffect, useMemo, useRef } from "react";
import { isSlowEffectiveType } from "@/components/home/hero-video";
import { useIsMobile } from "@/hooks/use-mobile";
import { useHeldAuth } from "@/lib/react/held-session";
import { usePagePathname, useRouter } from "@/platform/navigation";
import { KEEP_MS, useAskBeforePage } from "@/shared/convex/kept-queries";
import { adminTabBarFor } from "../admin-access";
import { useAdminBranch } from "../branch/branch-context";
import { whenIdle } from "../customer-visit/load/when-idle";
import { useAdminNav, useStaffAccess } from "../staff-access";
import type { Who } from "./ask-page";

/** A mouse only passing over a link asks nothing; the page's code starts loading at the same moment (platform/link). */
const REST_MS = 50;
/** The page that is open comes first. */
const SETTLE_MS = 2500;
/** Which questions each page asks: loaded once the first page is there, as the till's own page must stay small. */
const questions = () => import("./ask-page");
const adminLink = (target: EventTarget | null) => target instanceof Element ? target.closest<HTMLAnchorElement>("a[href^='/admin/']") : null;

/** Someone saving data, or on a line where each question is felt, gets nothing they did not ask for. */
function sparesData() {
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } };
  return !navigator.onLine || connection?.saveData === true || isSlowEffectiveType(connection?.effectiveType);
}

/**
 * Asks for a page of the admin a moment before it opens: as a mouse rests on its link or the keyboard reaches it, or as
 * a finger goes down on it. On a phone the pages of the tab bar are also asked for once, when nothing else is going on.
 */
export function AskEarly() {
  const client = useConvex(), askBefore = useAskBeforePage(), router = useRouter();
  const access = useStaffAccess(), branchId = useAdminBranch().current?.id, { userId } = useHeldAuth();
  const phone = useIsMobile(640), tabBar = useIsMobile(768), nav = useAdminNav();
  const who = useMemo<Who>(() => ({ access, branchId, userId, phone }), [access, branchId, userId, phone]);
  // Their customers close by the clock, so nothing is held for them (KeptQueriesProvider `off`).
  const on = access.ownList !== true;
  const page = usePagePathname(), at = useRef(page);
  useEffect(() => { at.current = page; }, [page]);

  useEffect(() => on ? whenIdle(() => { void questions().catch(() => {}); }) : undefined, [on]);

  useEffect(() => {
    if (!on) return;
    let over: HTMLAnchorElement | null = null, rest: ReturnType<typeof setTimeout> | undefined;
    // Without the code the page still asks for itself, as it always did.
    const ask = (link: HTMLAnchorElement) => { void questions().then(({ askPage }) => askPage(client, askBefore(), link.getAttribute("href")!, who), () => {}); };
    const soon = (link: HTMLAnchorElement | null) => {
      if (link === over) return;
      over = link;
      clearTimeout(rest);
      if (link) rest = setTimeout(() => { if (!sparesData()) ask(link); }, REST_MS);
    };
    const pointed = (event: PointerEvent) => { if (event.pointerType === "mouse") soon(adminLink(event.target)); };
    const focused = (event: FocusEvent) => { const link = adminLink(event.target); if (link?.matches(":focus-visible")) soon(link); };
    const touched = (event: TouchEvent) => { const link = adminLink(event.target); if (link) ask(link); };
    const pressed = (event: PointerEvent) => {
      const link = event.button === 0 ? adminLink(event.target) : null;
      if (link) void questions().then(({ askCustomer }) => askCustomer(askBefore(), link.getAttribute("href")!, who, at.current), () => {});
    };
    document.addEventListener("pointerover", pointed, { passive: true });
    document.addEventListener("focusin", focused);
    document.addEventListener("touchstart", touched, { passive: true });
    document.addEventListener("pointerdown", pressed, { passive: true });
    return () => {
      clearTimeout(rest);
      document.removeEventListener("pointerover", pointed);
      document.removeEventListener("focusin", focused);
      document.removeEventListener("touchstart", touched);
      document.removeEventListener("pointerdown", pressed);
    };
  }, [on, client, askBefore, who]);

  // Nothing runs beside a payment: not while the till or a receipt is open.
  const atTill = /^\/admin\/(checkout|receipt)(\/|$)/.test(page);
  // For whom that is done, by what it says: the account is a new object each time it is read again.
  const readied = useRef(""), person = useMemo(() => JSON.stringify(who), [who]);
  useEffect(() => {
    if (!on || !tabBar || atTill || readied.current === person || sparesData()) return;
    let next = () => {};
    const pages = adminTabBarFor(nav).filter(({ href }) => href !== page);
    const ready = () => {
      const item = pages.shift();
      if (!item) readied.current = person;
      if (!item || document.hidden) return;
      router.prefetch(item.href);
      void questions().then(({ askPage }) => askPage(client, askBefore(KEEP_MS), item.href, who, true), () => {});
      next = whenIdle(ready);
    };
    const settled = setTimeout(() => { next = whenIdle(ready); }, SETTLE_MS);
    return () => { clearTimeout(settled); next(); };
  }, [on, tabBar, atTill, page, nav, who, person, client, askBefore, router]);
  return null;
}
