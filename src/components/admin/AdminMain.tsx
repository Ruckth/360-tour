import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useNavigationPending, usePageChange } from "@/platform/navigation";
import { adminPagePath } from "@/components/admin/admin-routes";
import { SidebarInset } from "@/components/ui/sidebar";
import { PAGE_LOADING, takeDeferredFocus } from "@/lib/focus-return";
import { cn } from "@/lib/utils";

/** Once shown, the bar stays at least this long, so a quick page change reads as a blink, not a flicker. */
export const NAV_PROGRESS_MIN_MS = 300;
/** How long the finished bar takes to fade out. */
export const NAV_PROGRESS_FADE_MS = 200;

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";
function subscribeReducedMotion(onChange: () => void) {
  const media = window.matchMedia(REDUCED_MOTION);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}
const prefersReducedMotion = () => window.matchMedia(REDUCED_MOTION).matches;

/**
 * The admin's page region (<main>). From the moment staff open another page it is busy and shows a
 * thin top progress bar, while the current page stays on screen until the next one renders. Then
 * focus moves to the new page's heading, so screen readers announce it.
 */
export function AdminMain({ className, children }: { className?: string; children: ReactNode }) {
  // An alias such as /admin, opened from the page it redirects to (Today), changes no page.
  const pending = useNavigationPending(adminPagePath);
  const main = useRef<HTMLDivElement>(null);
  // What had focus when the navigation started: a sidebar link, the search field, a tab.
  const origin = useRef<Element | null>(null);
  usePageChange({
    pagePath: adminPagePath,
    onStart: () => {
      origin.current = document.activeElement;
    },
    onRendered: () => {
      if (main.current) {
        takeDeferredFocus(main.current);
        focusPageHeading(main.current, origin.current);
      }
      origin.current = null;
    },
    onSettled: () => {
      const closed = main.current ? takeDeferredFocus(main.current) : null;
      const wasInApp = closed !== null || (origin.current !== null && origin.current !== document.body);
      if (main.current && wasInApp) recoverFocus(main.current, closed?.opener ?? null);
      origin.current = null;
    },
  });
  return (
    <SidebarInset ref={main} aria-busy={pending || undefined} {...{ [PAGE_LOADING]: pending ? "" : undefined }} className={className}>
      <NavigationProgress pending={pending} />
      {children}
    </SidebarInset>
  );
}

/** An open dialog, sheet or popover holds focus; moving it out would only be pulled back. */
const OPEN_DIALOG = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [aria-modal="true"]';

/**
 * Moves focus to the new page's heading (`h1`, else `<main>`) when focus is still on what opened the
 * page (`origin`) or was lost with the old page. Focus stays where it is when staff moved it during the
 * wait (⌘K search), the new page focused a field, an open dialog holds it, or what opened the page is
 * part of the page and stayed (the Staff bookings tab strip). The admin's tab bar
 * (`data-admin-chrome`) counts as navigation, like the sidebar.
 */
function focusPageHeading(main: HTMLElement, origin: Element | null) {
  if (document.querySelector(OPEN_DIALOG)) return;
  const active = document.activeElement;
  const staysInPage = active !== null && main.contains(active) && !active.closest("[data-admin-chrome]");
  if (active && active !== document.body && (active !== origin || staysInPage)) return;
  focusHeading(main);
}

/**
 * After a navigation that ended on the page already on screen: focus lost on the way (a dialog closed
 * while it loaded, then Back) goes back to that dialog's opener, else to the page's heading.
 */
function recoverFocus(main: HTMLElement, opener: HTMLElement | null) {
  const active = document.activeElement;
  if ((active && active !== document.body) || document.querySelector(OPEN_DIALOG)) return;
  opener?.focus({ preventScroll: true });
  // No opener, or it took no focus (hidden, disabled, gone).
  if (!document.activeElement || document.activeElement === document.body) focusHeading(main);
}

function focusHeading(main: HTMLElement) {
  const heading = main.querySelector<HTMLElement>("h1") ?? main;
  if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

/**
 * First stop of Tab on an admin page, and seen only then: past the menu, on to what the page holds. It moves
 * focus and nothing else, so Back has no step of it.
 */
export function SkipToContent() {
  return (
    <button
      type="button"
      onClick={() => {
        const main = document.querySelector("main");
        if (main) focusHeading(main);
      }}
      className="sr-only rounded-lg bg-primary text-sm font-semibold text-primary-foreground focus-visible:not-sr-only focus-visible:fixed focus-visible:left-3 focus-visible:top-[calc(env(safe-area-inset-top)+0.75rem)] focus-visible:z-[70] focus-visible:min-h-11 focus-visible:px-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
    >
      Skip to content
    </button>
  );
}

type Phase = "hidden" | "loading" | "done";

/** The top bar: "loading" while the next page loads and at least NAV_PROGRESS_MIN_MS, then "done" while it fades. */
function NavigationProgress({ pending }: { pending: boolean }) {
  const reducedMotion = useSyncExternalStore(subscribeReducedMotion, prefersReducedMotion, () => false);
  const [phase, setPhase] = useState<Phase>("hidden");
  // Set during render, so the bar shows in the same frame as the moved sidebar highlight.
  if (pending && phase !== "loading") setPhase("loading");
  const shownAt = useRef(0);
  useEffect(() => {
    if (pending) shownAt.current = performance.now();
  }, [pending]);
  useEffect(() => {
    if (pending || phase === "hidden") return;
    const timer = phase === "loading"
      ? setTimeout(() => setPhase(reducedMotion ? "hidden" : "done"), Math.max(0, NAV_PROGRESS_MIN_MS - (performance.now() - shownAt.current)))
      : setTimeout(() => setPhase("hidden"), NAV_PROGRESS_FADE_MS);
    return () => clearTimeout(timer);
  }, [pending, phase, reducedMotion]);

  if (phase === "hidden") return null;
  return (
    <div
      aria-hidden="true"
      data-admin-nav-progress={phase}
      data-reduced-motion={reducedMotion || undefined}
      className="pointer-events-none fixed inset-x-0 top-[env(safe-area-inset-top)] z-[60] h-0.5"
    >
      <div
        className={cn(
          "h-full origin-left bg-primary",
          // Reduced motion: a still, full-width bar that appears and disappears without animating.
          !reducedMotion && (phase === "loading"
            ? "animate-[admin-nav-progress_8s_cubic-bezier(0.1,0.7,0.2,1)_forwards]"
            : "opacity-0 transition-opacity duration-200"),
        )}
      />
    </div>
  );
}
