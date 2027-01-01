import { usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { PayProgramme } from "convex/shared/staffPay/programme";
import { CalendarClock, History } from "lucide-react";
import { useState } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Row } from "@/components/ui/layout/row";
import { SaveStatus, type SaveStatusProps } from "@/components/ui/save-status";
import { Spinner } from "@/components/ui/spinner";
import { staffDate } from "@/shared/format/dates";
import { LIST, fullDate, payPathLabel } from "./staff-pay-copy";
import type { PayProgrammeEnabled } from "./use-pay-programme";

/** Top bar shared by Pay settings tabs: intro line + live save status + optional stale reload notice. */
export function PayTabBar({
  intro,
  saveProps,
  stale,
  onReload,
}: {
  intro: React.ReactNode;
  saveProps: SaveStatusProps;
  stale: boolean;
  onReload: () => Promise<void>;
}) {
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="max-w-[76ch] text-sm text-muted-foreground">{intro}</div>
        <SaveStatus {...saveProps} plain />
      </div>
      {stale ? (
        <p role="status" className="text-sm text-amber-800 dark:text-amber-300">
          These pay settings changed ·{" "}
          <Button type="button" size="sm" variant="link" className="h-auto p-0" onClick={() => void onReload()}>
            Load current settings
          </Button>
        </p>
      ) : null}
    </div>
  );
}

/**
 * Shared footer for Levels, Commission groups and Level-up rules:
 * - Scheduled changes waiting to start (each with Cancel)
 * - History disclosure (`programme.history`, paginated)
 * - One muted "Defaults in use" line when no version has been saved yet
 */
export function PayProgrammeFooter({
  current,
  programme,
  onCancelScheduled,
}: {
  current: PayProgrammeEnabled;
  programme: PayProgramme;
  onCancelScheduled: (version: number) => Promise<boolean>;
}) {
  const [cancelling, setCancelling] = useState<number | null>(null);

  return (
    <div className="grid gap-4 border-t border-border pt-4">
      {current.scheduled.length > 0 ? (
        <section className="grid gap-2" aria-label="Scheduled changes">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold">
            <CalendarClock aria-hidden className="size-4 text-muted-foreground" />
            Scheduled
          </h3>
          <ul className={LIST}>
            {current.scheduled.map((row) => (
              <Row
                key={row.version}
                onClick={() => {}}
                disabled
                title={`Starts ${fullDate(row.effectiveFrom)}`}
                subtitle={
                  <span className="grid gap-0.5">
                    {row.changes.map((change) => (
                      <span key={`${row.version}-${change.path}`}>
                        {payPathLabel(change.path, programme)}: {change.before} → {change.after}
                      </span>
                    ))}
                    {row.reason ? <span>Reason: {row.reason}</span> : null}
                  </span>
                }
                trailing={
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={cancelling === row.version}
                    onClick={async () => {
                      setCancelling(row.version);
                      try {
                        await onCancelScheduled(row.version);
                      } finally {
                        setCancelling(null);
                      }
                    }}
                  >
                    {cancelling === row.version ? "Cancelling…" : "Cancel"}
                  </Button>
                }
              />
            ))}
          </ul>
        </section>
      ) : null}

      <Disclosure
        lazy="first-open"
        label={
          <span className="inline-flex items-center gap-1.5">
            <History aria-hidden className="size-4 text-muted-foreground" />
            History
          </span>
        }
      >
        <PayProgrammeHistoryList programme={programme} />
      </Disclosure>

      {current.defaultsInUse ? (
        <p className="text-xs text-muted-foreground">Defaults in use</p>
      ) : null}
    </div>
  );
}

function PayProgrammeHistoryList({ programme }: { programme: PayProgramme }) {
  const page = usePaginatedQuery(api.services.pay.programme.history, {}, { initialNumItems: 5 });

  if (page.status === "LoadingFirstPage") {
    return <Spinner label="Loading history" />;
  }
  if (page.results.length === 0) {
    return <p className="text-sm text-muted-foreground">No changes yet.</p>;
  }

  return (
    <div className="grid gap-2">
      <ul className={LIST}>
        {page.results.map((entry) => {
          const badge =
            entry.status === "scheduled"
              ? { tone: "info" as const, label: `Starts ${fullDate(entry.effectiveFrom)}` }
              : entry.status === "undone"
                ? { tone: "muted" as const, label: "Undone" }
                : entry.status === "cancelled"
                  ? { tone: "muted" as const, label: "Cancelled" }
                  : null;
          return (
            <li key={entry.version} className="grid gap-1 px-3 py-2.5 text-sm sm:px-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{entry.savedByEmail}</span>
                <span className="text-xs text-muted-foreground">{staffDate(entry.savedAt)}</span>
                {badge ? <StatusBadge plain tone={badge.tone} label={badge.label} /> : null}
              </div>
              {entry.reason ? <p className="text-xs text-muted-foreground">{entry.reason}</p> : null}
              <ul className="grid gap-0.5 text-xs text-muted-foreground">
                {entry.changes.map((change) => (
                  <li key={`${entry.version}-${change.path}`}>
                    {payPathLabel(change.path, programme)}: {change.before} → {change.after}
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
      {page.status === "CanLoadMore" ? (
        <div>
          <Button type="button" size="sm" variant="ghost" onClick={() => page.loadMore(5)}>
            Show more
          </Button>
        </div>
      ) : null}
    </div>
  );
}
