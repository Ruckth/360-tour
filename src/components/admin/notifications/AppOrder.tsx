import { api } from "convex/_generated/api";
import type { Plan, Use } from "convex/shared/notifications/rules";
import type { App, NotificationConfig } from "convex/shared/notifications/types";
import { useQuery } from "convex/react";
import { ChevronDown, ChevronUp, GripVertical, Mail } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ContactAppBrandIcon } from "@/components/chat/ContactAppBrandIcon";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { APP_NAMES, notReadyWords, type Ready } from "./words";

export function AppMark({ app }: { app: App }) {
  return app === "email" ? <Mail aria-hidden className="size-4 shrink-0" /> : <ContactAppBrandIcon app={app} className="size-4 shrink-0" />;
}

/** Why an app can't be used now. The page reads this already, so nothing more is asked. */
export function useNotReady() {
  const apps = useQuery(api.notifications.settings.get, {})?.apps;
  return (app: App) => notReadyWords(apps?.find(({ id }) => id === app)?.code);
}

const USES: [Use, string][] = [["every", "Every time"], ["turn", "Until one works"], ["never", "Don't use"]];

/** The order of the apps and how each is used: by dragging, or with the arrow buttons. */
export function AppOrder({ plan, allowed, ready, onChange, label }: {
  plan: Plan<App>;
  allowed: NotificationConfig["allowed"];
  ready: Ready;
  onChange: (plan: Plan<App>) => void;
  label: string;
}) {
  const notReady = useNotReady();
  const list = useRef<HTMLOListElement>(null);
  const focus = useRef<{ app: App; way: -1 | 1 } | null>(null);
  const [dragged, setDragged] = useState<App | null>(null);
  const [said, setSaid] = useState("");

  // The window's listeners of a drag outlive the render they started in.
  const latest = useRef({ plan, onChange });
  useEffect(() => { latest.current = { plan, onChange }; });
  const endDrag = useRef<() => void>(undefined);
  useEffect(() => () => endDrag.current?.(), []);

  const move = (app: App, to: number) => {
    const { plan: now, onChange: change } = latest.current;
    const from = now.order.indexOf(app);
    if (to < 0 || to >= now.order.length || to === from) return false;
    const order = now.order.filter((other) => other !== app);
    order.splice(to, 0, app);
    latest.current = { plan: { ...now, order }, onChange: change };
    change({ ...now, order });
    setSaid(`${APP_NAMES[app]} is now number ${to + 1} of ${order.length}.`);
    return true;
  };

  // A moved row keeps the keyboard: on the same arrow, or on the other one at either end.
  useEffect(() => {
    const wanted = focus.current;
    if (!wanted) return;
    focus.current = null;
    const row = list.current?.querySelector(`[data-app="${wanted.app}"]`);
    const button = row?.querySelector<HTMLButtonElement>(`[data-way="${wanted.way}"]:not(:disabled)`) ?? row?.querySelector<HTMLButtonElement>("[data-way]:not(:disabled)");
    button?.focus();
  });

  // Listens on the window: the row moves under the finger, which would end a capture on its handle.
  const startDrag = (app: App) => {
    endDrag.current?.();
    setDragged(app);
    const over = (event: PointerEvent) => {
      const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-app]") ?? [])];
      const to = rows.findIndex((row) => { const box = row.getBoundingClientRect(); return event.clientY >= box.top && event.clientY <= box.bottom; });
      if (to >= 0) move(app, to);
    };
    const end = () => {
      window.removeEventListener("pointermove", over);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      setDragged(null);
    };
    window.addEventListener("pointermove", over);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    endDrag.current = end;
  };

  return (
    <>
      <ol ref={list} aria-label={label} className="grid min-w-0 grid-cols-[minmax(0,1fr)] rounded-md border border-border">
        {plan.order.map((app, index) => {
          const off = !ready[app] ? notReady(app) : !allowed[app] ? "Turned off under General rules" : "";
          return (
            <li key={app} data-app={app} className={`grid min-w-0 grid-cols-[auto_auto_auto_minmax(0,1fr)_auto] items-center gap-x-2 border-b border-border p-2 last:border-b-0 ${dragged === app ? "bg-muted" : ""}`}>
              <span
                aria-hidden
                data-testid={`drag-${app}`}
                className="grid size-11 cursor-grab touch-none place-items-center text-muted-foreground"
                onPointerDown={(event) => { event.preventDefault(); startDrag(app); }}
              >
                <GripVertical className="size-4" />
              </span>
              <span className="w-4 text-sm font-semibold">{index + 1}</span>
              <AppMark app={app} />
              <span className="min-w-0">
                <span className="block font-medium">{APP_NAMES[app]}</span>
                {off ? <span className="block text-xs text-muted-foreground">{off}</span> : null}
              </span>
              <span className="flex items-center gap-1">
                <Button type="button" variant="ghost" size="icon" className="size-11" data-way={-1} disabled={index === 0} aria-label={`Move ${APP_NAMES[app]} earlier`} onClick={() => { if (move(app, index - 1)) focus.current = { app, way: -1 }; }}>
                  <ChevronUp aria-hidden className="size-4" />
                </Button>
                <Button type="button" variant="ghost" size="icon" className="size-11" data-way={1} disabled={index === plan.order.length - 1} aria-label={`Move ${APP_NAMES[app]} later`} onClick={() => { if (move(app, index + 1)) focus.current = { app, way: 1 }; }}>
                  <ChevronDown aria-hidden className="size-4" />
                </Button>
              </span>
              {ready[app] ? (
                <span className="col-start-4 col-end-6 pt-1">
                  <Select value={plan.use[app]} onValueChange={(use) => onChange({ ...plan, use: { ...plan.use, [app]: use as Use } })}>
                    <SelectTrigger aria-label={`How to use ${APP_NAMES[app]}`} className="min-h-11 w-full max-w-48"><SelectValue /></SelectTrigger>
                    <SelectContent>{USES.map(([use, words]) => <SelectItem key={use} value={use} className="pointer-coarse:min-h-11">{words}</SelectItem>)}</SelectContent>
                  </Select>
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
      <span role="status" className="sr-only">{said}</span>
    </>
  );
}
