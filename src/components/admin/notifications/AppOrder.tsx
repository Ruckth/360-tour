import type { Plan, Use } from "convex/shared/notifications/rules";
import type { App, NotificationConfig } from "convex/shared/notifications/types";
import { ChevronDown, ChevronUp, GripVertical, Mail } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ContactAppBrandIcon } from "@/components/chat/ContactAppBrandIcon";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { APP_NAMES, type Ready } from "./words";

export function AppMark({ app }: { app: App }) {
  return app === "email" ? <Mail aria-hidden className="size-4 shrink-0" /> : <ContactAppBrandIcon app={app} className="size-4 shrink-0" />;
}

const USES: [Use, string][] = [["every", "Every time"], ["turn", "One by one"], ["never", "Don't use"]];

/** The order of the apps and how each is used: by dragging, or with the arrow buttons. */
export function AppOrder({ plan, allowed, ready, onChange, label }: {
  plan: Plan<App>;
  allowed: NotificationConfig["allowed"];
  ready: Ready;
  onChange: (plan: Plan<App>) => void;
  label: string;
}) {
  const list = useRef<HTMLOListElement>(null);
  const focus = useRef<{ app: App; way: -1 | 1 } | null>(null);
  const [dragged, setDragged] = useState<App | null>(null);
  const [said, setSaid] = useState("");

  const move = (app: App, to: number) => {
    const from = plan.order.indexOf(app);
    if (to < 0 || to >= plan.order.length || to === from) return false;
    const order = plan.order.filter((other) => other !== app);
    order.splice(to, 0, app);
    onChange({ ...plan, order });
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

  const drag = (app: App, y: number) => {
    const rows = [...(list.current?.querySelectorAll<HTMLElement>("[data-app]") ?? [])];
    const over = rows.findIndex((row) => { const box = row.getBoundingClientRect(); return y >= box.top && y <= box.bottom; });
    if (over >= 0) move(app, over);
  };

  return (
    <>
      <ol ref={list} aria-label={label} className="grid min-w-0 grid-cols-[minmax(0,1fr)] rounded-md border border-border">
        {plan.order.map((app, index) => {
          const off = !ready[app] ? "Not set up yet" : !allowed[app] ? "Turned off under General rules" : "";
          return (
            <li key={app} data-app={app} className={`flex min-w-0 flex-wrap items-center gap-2 border-b border-border p-2 last:border-b-0 ${dragged === app ? "bg-muted" : ""}`}>
              <span
                aria-hidden
                data-testid={`drag-${app}`}
                className="grid size-11 shrink-0 cursor-grab touch-none place-items-center text-muted-foreground"
                onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); setDragged(app); }}
                onPointerMove={(event) => { if (dragged === app) drag(app, event.clientY); }}
                onPointerUp={() => setDragged(null)}
                onPointerCancel={() => setDragged(null)}
              >
                <GripVertical className="size-4" />
              </span>
              <span className="w-4 shrink-0 text-sm font-semibold">{index + 1}</span>
              <AppMark app={app} />
              <span className="min-w-24 flex-1">
                <span className="block font-medium">{APP_NAMES[app]}</span>
                {off ? <span className="block text-xs text-muted-foreground">{off}</span> : null}
              </span>
              <span className="ml-auto flex items-center gap-1">
                {ready[app] ? (
                  <Select value={plan.use[app]} onValueChange={(use) => onChange({ ...plan, use: { ...plan.use, [app]: use as Use } })}>
                    <SelectTrigger aria-label={`How to use ${APP_NAMES[app]}`} className="min-h-11 w-36"><SelectValue /></SelectTrigger>
                    <SelectContent>{USES.map(([use, words]) => <SelectItem key={use} value={use} className="pointer-coarse:min-h-11">{words}</SelectItem>)}</SelectContent>
                  </Select>
                ) : null}
                <Button type="button" variant="ghost" size="icon" className="size-11" data-way={-1} disabled={index === 0} aria-label={`Move ${APP_NAMES[app]} earlier`} onClick={() => { if (move(app, index - 1)) focus.current = { app, way: -1 }; }}>
                  <ChevronUp aria-hidden className="size-4" />
                </Button>
                <Button type="button" variant="ghost" size="icon" className="size-11" data-way={1} disabled={index === plan.order.length - 1} aria-label={`Move ${APP_NAMES[app]} later`} onClick={() => { if (move(app, index + 1)) focus.current = { app, way: 1 }; }}>
                  <ChevronDown aria-hidden className="size-4" />
                </Button>
              </span>
            </li>
          );
        })}
      </ol>
      <span role="status" className="sr-only">{said}</span>
    </>
  );
}
