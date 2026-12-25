import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { exactDifference, exactNumber } from "convex/shared/healthResults";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { resortTodayIso } from "convex/shared/time";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/shared/format/dates";
import { lazyPart } from "../../load/lazy-part";

/** Shared by the health cards and entry forms (Part D). Staff words are English; customer words are in messages/health. */

export { errorText } from "./error-text";
export type HealthData = FunctionReturnType<typeof api.visits.health.results>;
export type HealthResult = HealthData["results"][number];
export type HealthStatus = FunctionReturnType<typeof api.visits.health.status>;

export const healthHidden = (permissions: readonly CustomerPermission[]) => !permissions.includes("healthSee") && !permissions.includes("healthAdd");

export const RULE_WORDS = { gentle: "Gentle pressure only", hold: "Ask the doctor before treatment" } as const;

export const day = (date: string) => formatDate(date);
export const number = exactNumber;
/** "0.7 lower than 14 Sep 2026": the change and nothing about what it means. */
export function change(value: number, last: number | undefined, lastDate: string | undefined) {
  if (last === undefined || !lastDate) return "First result";
  const difference = exactDifference(value, last);
  return difference === 0 ? `Same as ${day(lastDate)}` : `${number(Math.abs(difference))} ${difference < 0 ? "lower" : "higher"} than ${day(lastDate)}`;
}

/**
 * The measurements of one number, oldest first. `gap`: a result of the same kind in between did not
 * measure it, so no line is drawn across it.
 */
export type Point = { date: string; value: number; gap?: boolean };
export function series(results: readonly HealthResult[], key: string): Point[] {
  const kinds = new Set(results.filter((result) => result.values.some((row) => row.key === key)).map((result) => result.kind));
  const points: Point[] = [];
  let missed = false;
  for (const result of [...results].reverse()) {
    if (!kinds.has(result.kind)) continue;
    const value = result.values.find((row) => row.key === key)?.value;
    if (typeof value !== "number") { missed = true; continue; }
    points.push({ date: result.date, value, ...(missed && points.length ? { gap: true } : {}) });
    missed = false;
  }
  return points;
}

const ConsentPanel = lazyPart(() => import("../ConsentPanel"));

/**
 * A card of health results has nothing to show until the customer agrees, and none while health records
 * are off: it is left out, with no Add button. True also for a visit without a customer (the card says so).
 * Undefined until that is known: the card then draws `<RecordsComing />`.
 */
export function useRecordsOpen(customerId: Id<"customers"> | null, permissions: readonly CustomerPermission[]) {
  const status = useQuery(api.visits.health.status, customerId && !healthHidden(permissions) ? { customerId } : "skip");
  if (!customerId) return true;
  return status && status.on && status.consent?.state === "agreed";
}

/** Takes no room, and says the card is still on its way, so its column isn't taken for an empty one. */
export const RecordsComing = () => <span hidden data-loading="" />;

/**
 * One card or form about health: loading, switched off, no agreement, or the content. A person without
 * `healthSee` and `healthAdd` sees only that the card isn't open to them. Only the gate with `ask`
 * asks the customer to agree; the others say where that is done.
 */
export function HealthGate({ customerId, permissions, ask = false, children }: {
  customerId: Id<"customers"> | null;
  permissions: readonly CustomerPermission[];
  ask?: boolean;
  children: (status: HealthStatus) => ReactNode;
}) {
  const allowed = permissions.includes("healthSee") || permissions.includes("healthAdd");
  const status = useQuery(api.visits.health.status, customerId && allowed ? { customerId } : "skip");
  const agreed = status ? status.on && status.consent?.state === "agreed" : undefined;
  const asked = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  // After agreeing, the button that asked is gone: go to the card's first action.
  useEffect(() => {
    if (agreed === false) asked.current = true;
    if (!ask || !agreed || !asked.current) return;
    asked.current = false;
    const timer = window.setTimeout(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      content.current?.closest("section")?.querySelector<HTMLElement>("header button")?.focus();
    }, 50);
    return () => window.clearTimeout(timer);
  }, [ask, agreed]);
  if (!allowed) return <p className="text-sm text-muted-foreground">You can’t see this.</p>;
  if (!customerId) return <p className="text-sm text-muted-foreground">Link a customer to keep health records.</p>;
  if (!status) return <SkeletonRows label="Loading health records" rows={2} />;
  if (!agreed) {
    if (!ask) return <p className="text-sm text-muted-foreground">{status.on ? "No agreement to keep health records." : "Health records are switched off, so nothing can be added or shown."}</p>;
    return (
      <Suspense fallback={<SkeletonRows label="Loading" rows={2} />}>
        <ConsentPanel customerId={customerId} status={status} permissions={permissions} />
      </Suspense>
    );
  }
  return <div ref={content} className="contents">{children(status)}</div>;
}

/** The numbers as they will be stored, shown before saving. */
export function Kept({ rows }: { rows: readonly string[] }) {
  return rows.length ? (
    <div role="group" aria-label="Will be saved as" className="rounded-lg bg-muted p-3 text-sm">
      <p className="font-medium">Will be saved as</p>
      <ul className="tabular-nums [overflow-wrap:anywhere]">{rows.map((row) => <li key={row}>{row}</li>)}</ul>
    </div>
  ) : null;
}

/** A form that just opened starts at its first box. */
export function FocusFirst({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>('input:not([type="file"]):not([tabindex="-1"]), textarea')?.focus();
  }, []);
  return <div ref={box} className="contents">{children}</div>;
}

/** A form that closed gives focus back to the button that opened it, named by its `data-focus`. */
export function useReturnFocus(open: boolean) {
  const root = useRef<HTMLDivElement>(null);
  const from = useRef("");
  useEffect(() => {
    if (open || !from.current) return;
    let tries = 0, timer = 0;
    // A button inside the results is back only after they were read again.
    const go = () => {
      const button = [...root.current?.querySelectorAll<HTMLElement>("[data-focus]") ?? []].find((item) => item.dataset.focus === from.current);
      if (button) { button.focus(); from.current = ""; } else if (tries++ < 60) timer = window.setTimeout(go, 50);
    };
    go();
    return () => window.clearTimeout(timer);
  }, [open]);
  return { root, remember: (key: string) => { from.current = key; } };
}

/** The resort's day, moving on at midnight while the page stays open. */
function useResortDay() {
  const [today, setToday] = useState(() => resortTodayIso());
  useEffect(() => {
    const timer = window.setInterval(() => setToday(resortTodayIso()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return today;
}

/** Records the reading (visits/health:open), then answers with the results. */
export function useHealthData(customerId: Id<"customers">, enabled: boolean) {
  const open = useMutation(api.visits.health.open);
  const today = useResortDay();
  const [opened, setOpened] = useState<string | null>(null);
  const [failed, setFailed] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Each customer and each day is its own reading on record.
  const reading = `${customerId}:${today}`;
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    open({ customerId }).then(() => current && setOpened(reading), () => current && setFailed(attempt));
    return () => { current = false; };
  }, [customerId, reading, enabled, open, attempt]);
  const data = useQuery(api.visits.health.results, enabled && opened === reading ? { customerId, limit: 100 } : "skip");
  return { data, failed: failed === attempt, retry: () => setAttempt((value) => value + 1) };
}

/** The content of a card that reads results: needs `healthSee`, loading and retry states included. */
export function HealthResults({ customerId, permissions, children }: {
  customerId: Id<"customers">; permissions: readonly CustomerPermission[]; children: (data: HealthData) => ReactNode;
}) {
  const see = permissions.includes("healthSee");
  const { data, failed, retry } = useHealthData(customerId, see);
  if (!see) return null;
  if (failed) return <p role="alert" className="text-sm">Couldn’t load the results. <Button size="sm" variant="outline" onClick={retry}>Try again</Button></p>;
  return data ? <>{children(data)}</> : <SkeletonRows label="Loading results" rows={3} />;
}

export function CardShell({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="grid min-w-0 content-start gap-3 rounded-xl border border-border bg-card p-4">
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        {actions ? <div className="flex min-w-0 flex-wrap items-center gap-2">{actions}</div> : null}
      </header>
      {children}
    </section>
  );
}
