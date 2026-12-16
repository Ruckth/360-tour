import { usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { Save } from "lucide-react";
import { useMemo, useState } from "react";
import type { CommerceCopy, HistoryEntry } from "@/components/checkout/types";
import { HistoryEntries } from "@/components/checkout/EditHistory";
import { Button } from "@/components/ui/button";
import { ReasonField } from "@/components/ui/reason-field";
import { formatMoney } from "@/shared/format";
import { staffDate } from "@/shared/format/dates";
import { pathLabel, plural, shortDate } from "../programme-copy";

type Version = FunctionReturnType<typeof api.marketing.program.history>["page"][number];

const WORDS: Record<string, string> = { "history.title": "History", "history.empty": "No changes yet", "history.loadMore": "Show more" };
const copy: CommerceCopy = {
  // Each row's headline arrives as a `renamed` fact's name; the rest are this page's own words.
  t: (key, values) => (key === "history.facts.renamed" ? String(values?.name ?? "") : key === "history.by" ? `By ${values?.staff ?? ""}` : WORDS[key] ?? key),
  money: (satang) => formatMoney(satang),
  date: (at) => staffDate(at),
};

const DEFAULTS_CHIPS = ["Keep the starting rules", "Record before launch"] as const;

/** "Friend offer · Stays", "3 settings" when one save changed several, or "Defaults saved" (no change of its own). */
function headline(version: Version, partnerName: (id: string) => string | undefined) {
  const own = version.changes.filter((change) => change.from === undefined);
  const what = !own.length ? "Defaults saved" : own.length === 1 ? pathLabel(own[0]!.path, partnerName) : plural(own.length, "setting");
  const state = version.status === "undone" ? "Undone" : version.status === "cancelled" ? "Cancelled" : version.status === "scheduled" ? `Starts ${shortDate(version.effectiveFrom)}` : null;
  return state ? `${what} · ${state}` : what;
}

/** Before → after per change, then when it applies. */
function lines(version: Version, partnerName: (id: string) => string | undefined) {
  const own = version.changes.filter((change) => change.from === undefined);
  const changes = own.map((change) => `${own.length > 1 ? `${pathLabel(change.path, partnerName)}: ` : ""}${change.before} → ${change.after}`);
  const carried = version.changes.length - own.length;
  const when = version.money ? (version.effectiveAt > version.savedAt ? `Starts ${shortDate(version.effectiveFrom)}; earlier bookings keep theirs` : "New bookings only") : null;
  return [...changes, ...(carried ? [`Also includes ${plural(carried, "earlier change")}`] : []), ...(when ? [when] : [])];
}

/**
 * Programme History: who changed what, when and why, newest first, five at a time,
 * through the checkout History renderer as Settings › Checkout rules uses it.
 */
export function SettingsHistory({ partnerName, defaultsInUse, onSaveDefaults }: {
  partnerName: (id: string) => string | undefined;
  defaultsInUse: boolean;
  /** The owner's "Save defaults" (records the defaults as a version, with a reason); absent for everyone else. */
  onSaveDefaults?: (reason: string) => Promise<boolean>;
}) {
  const page = usePaginatedQuery(api.marketing.program.history, {}, { initialNumItems: 5 });
  const { results, describe } = useMemo(() => {
    const byEntry = new Map<string, string[]>();
    const entries: HistoryEntry[] = page.results.map((version) => {
      const entryId = `v${version.version}`;
      byEntry.set(entryId, lines(version, partnerName));
      return {
        entryId, at: version.savedAt, balance: null,
        fact: { key: "renamed", name: headline(version, partnerName) },
        staff: { actorName: version.savedByEmail, reason: null, reasonText: version.reasonHidden ? "Reason hidden" : version.reason },
      };
    });
    return { results: entries, describe: (entry: HistoryEntry) => byEntry.get(entry.entryId) ?? [] };
  }, [page.results, partnerName]);
  return (
    <div className="grid gap-2">
      {defaultsInUse ? <DefaultsInUse onSave={onSaveDefaults} /> : null}
      <HistoryEntries page={{ results, status: page.status, loadMore: page.loadMore }} copy={copy} audience="staff" describe={describe} />
    </div>
  );
}

/** No version in force: the defaults apply. The owner can save them as they are, with a reason for History. */
function DefaultsInUse({ onSave }: { onSave?: (reason: string) => Promise<boolean> }) {
  const [reason, setReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    const text = reason?.trim() ?? "";
    if (!text) return setError("Add a reason: it goes into History.");
    if (await onSave?.(text)) setReason(null);
  }
  return (
    <div className="grid gap-2 rounded-lg border border-dashed border-border px-3 py-2" data-testid="defaults-in-use">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-0 flex-1 basis-52 text-xs text-muted-foreground">
          Defaults in use. No saved version is in force yet; the first change you save records them with it.
        </p>
        {onSave && reason === null ? (
          <Button type="button" size="sm" variant="outline" onClick={() => setReason("")}>
            <Save className="size-4" />Save defaults
          </Button>
        ) : null}
      </div>
      {onSave && reason !== null ? (
        <div className="grid gap-2 border-t border-dashed border-border pt-2">
          <ReasonField
            compact id="reason-defaults" label="Reason" value={reason} chips={DEFAULTS_CHIPS} maxLength={500} error={error}
            onChange={(next) => {
              setReason(next);
              setError(null);
            }}
          />
          <span className="flex flex-wrap justify-end gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => setReason(null)}>Cancel</Button>
            <Button type="button" size="sm" onClick={() => void save()}>Save</Button>
          </span>
        </div>
      ) : null}
    </div>
  );
}
