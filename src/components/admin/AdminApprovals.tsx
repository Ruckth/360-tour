import { Bell, BellOff } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { CheckoutStaffControls, type ApprovalsHandle } from "@/components/checkout/ApprovalsPanel";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { useOpenHoldLabel } from "@/components/stock/open-hold-count";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useSearchParams } from "@/platform/navigation";
import { useRequestsWaiting } from "./use-requests-waiting";

/*
 * Approvals in the admin: one queue and panel for the whole frame (AdminApprovalsQueue), and a
 * button wherever the navigation on screen has room for it: the sidebar header, the rail, the
 * phone menu, and above the phone tab bar while approvals wait. The admin has no top bar, so the panel has no fixed place of its own.
 */

type Store = { get: () => ApprovalsHandle | null; set: (handle: ApprovalsHandle | null) => void; subscribe: (listener: () => void) => () => void };

function createStore(): Store {
  let handle: ApprovalsHandle | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => handle,
    set: (next) => {
      handle = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const StoreContext = createContext<Store | null>(null);
const nothing = () => null;
const noSubscription = () => () => {};

export function AdminApprovalsProvider({ children }: { children: ReactNode }) {
  const [store] = useState(createStore);
  return <StoreContext.Provider value={store}>{children}</StoreContext.Provider>;
}

/** The queue as the navigation shows it; null for someone who doesn't approve. */
export function useAdminApprovals(): ApprovalsHandle | null {
  const store = useContext(StoreContext);
  return useSyncExternalStore(store?.subscribe ?? noSubscription, store?.get ?? nothing, nothing);
}

/** The approvals queue and its panel, with no button of its own. */
export function AdminApprovalsQueue() {
  const store = useContext(StoreContext);
  const holds = useOpenHoldLabel();
  const requests = useRequestsWaiting();
  // A staff message about one request opens the panel on it.
  const linked = useSearchParams().get("approval") ?? undefined;
  if (!store) return null;
  return (
    <InlineErrorBoundary message="Approvals didn’t load." renderFallback={(retry) => <Unavailable publish={store.set} retry={retry} />}>
      <CheckoutStaffControls heldGoods={holds} requests={requests} publish={store.set} linked={linked} />
    </InlineErrorBoundary>
  );
}

function Unavailable({ publish, retry }: { publish: (handle: ApprovalsHandle | null) => void; retry: () => void }) {
  useEffect(() => {
    publish({ state: "unavailable", retry });
    return () => publish(null);
  }, [publish, retry]);
  return <span role="status" className="sr-only">Approvals are unavailable.</span>;
}

const BUTTON = "relative inline-flex shrink-0 items-center justify-center outline-none transition-colors focus-visible:ring-2 focus-visible:ring-sidebar-ring";
const LOOKS = {
  // Beside the search field in the sidebar and the phone menu, its height.
  icon: "size-9 rounded-md text-gold-text hover:bg-sidebar-accent max-xl:size-11 pointer-coarse:size-11",
  // The rail (iPads, the collapsed desktop sidebar), the size of its section tiles.
  tile: "size-10 rounded-xl text-gold-text hover:bg-sidebar-accent/60 pointer-coarse:size-11",
  // Floating above the phone tab bar's Menu while approvals wait.
  float: "size-12 rounded-full border border-sidebar-border bg-sidebar text-gold-text shadow-lg",
};
const COUNT = "absolute -top-0.5 -right-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-gold px-1 font-sans text-[10px] font-semibold leading-none text-navy tabular-nums";

/**
 * Approvals in the navigation: a bell with the number waiting, which opens the panel over the
 * current page. `onOpen` runs first and returns where focus goes when the panel closes (the phone
 * menu closes itself and returns Menu); by default, this button.
 */
export function ApprovalsNavButton({ look, side = "bottom", onOpen }: { look: keyof typeof LOOKS; side?: "bottom" | "right" | "top"; onOpen?: () => HTMLElement | null }) {
  const approvals = useAdminApprovals();
  const button = useRef<HTMLButtonElement>(null);
  const [problemOpen, setProblemOpen] = useState(false);
  if (!approvals) return null;

  if (approvals.state === "unavailable") {
    return (
      <Popover open={problemOpen} onOpenChange={setProblemOpen}>
        <PopoverTrigger asChild>
          <button ref={button} type="button" aria-label="Approvals unavailable" data-approvals="" className={cn(BUTTON, LOOKS[look])}>
            <BellOff aria-hidden className="size-5" />
          </button>
        </PopoverTrigger>
        <PopoverContent side={side} align="start" aria-label="Approvals unavailable" data-approvals="">
          <p className="text-sm">The approval queue could not be loaded.</p>
          <Button
            type="button"
            size="sm"
            className="mt-2"
            onClick={() => {
              setProblemOpen(false);
              approvals.retry();
              // The retried queue replaces this button with the bell; keep focus on it.
              requestAnimationFrame(() => button.current?.focus());
            }}
          >
            Try again
          </Button>
        </PopoverContent>
      </Popover>
    );
  }

  const { count, more, missed, heldGoods, requests, open } = approvals;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          ref={button}
          type="button"
          data-testid="approvals-button"
          data-approvals=""
          className={cn(BUTTON, LOOKS[look])}
          onClick={(event) => open(onOpen ? onOpen() : event.currentTarget)}
        >
          <Bell aria-hidden className="size-5" />
          <span className="sr-only">Approvals</span>
          {heldGoods ? <span className="sr-only">, {heldGoods}</span> : null}
          {requests ? <span className="sr-only">, {requests.label}</span> : null}
          {count ? (
            <span data-approval-count="" className={COUNT}>
              {count}{more ? "+" : ""}
              <span className="sr-only"> waiting</span>
            </span>
          ) : missed ? (
            <span data-approval-count="" className={cn(COUNT, "bg-destructive text-white")}>
              {missed}
              <span className="sr-only"> missed</span>
            </span>
          ) : null}
        </button>
      </TooltipTrigger>
      <TooltipContent side={side}>Approvals</TooltipContent>
    </Tooltip>
  );
}
