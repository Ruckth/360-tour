import { useConvex, useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { History, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { programmeProblems, sameValue, type ProgrammeSettings } from "convex/shared/referralProgram";
import { addDays } from "convex/shared/dates";
import { resortTodayIso } from "convex/shared/time";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { InfoTip } from "@/components/ui/info-tip";
import { PaneHeader } from "@/components/ui/layout/pane-header";
import { Row } from "@/components/ui/layout/row";
import { ReasonField } from "@/components/ui/reason-field";
import { SaveStatus, useSaveStatus } from "@/components/ui/save-status";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { Callout } from "../MarketingBits";
import { MONEY_CHIPS, isStale, programmeErrorText, shortDate } from "./programme-copy";
import { SettingsHistory } from "./settings/SettingsHistory";
import { newOffer, newOverride, newType, settingSections, type Partner, type RowsContext, type SettingRow } from "./settings/rows";

type P = ProgrammeSettings;
type Current = FunctionReturnType<typeof api.marketing.program.current>;
type Base = { version: number; inForce: number; settings: P };
type Edit = { id: string; draft: unknown; reason: string; from: string; error: string | null; version: number };

const LIST = "divide-y divide-border rounded-lg border border-border";
/** Sections other screens link to (`?tab=settings#guest-invites`), by section id. */
const ANCHORS: Record<string, string> = { invites: "guest-invites" };
const REASON_NEEDED = "Add a reason: it goes into History.";
/** A stepper row saves once the steps pause this long. */
const STEP_PAUSE_MS = 600;
/** setTimeout's longest wait. */
const MAX_WAIT_MS = 2 ** 31 - 1;

/**
 * Marketing › Affiliates › Settings: every programme rule as one Row in five
 * sections. Money rows keep a draft with a reason and a start date; the rest save as they change.
 * SaveStatus offers Undo (program.undo). Off: an explanation only.
 */
export function SettingsTab() {
  const current = useQuery(api.marketing.program.current, {});
  const partners = useQuery(api.marketing.affiliates.listAffiliates, {});
  return (
    <div className="mx-auto grid w-full min-w-0 max-w-7xl px-4 py-4 sm:px-6">
      {current === undefined ? <Spinner label="Loading programme settings" />
        : !current.enabled ? (
          <Callout title="The affiliate programme is off">
            Partner rates, guest invite rewards, payouts and the partner portal are set here once the programme is switched on
            (AFFILIATE_PROGRAMME_ENABLED). Until then referrals are tracked and reviewed as today, with nothing paid.
          </Callout>
        ) : <SettingsPane current={current} partners={(partners?.rows ?? []) as Partner[]} />}
    </div>
  );
}

/**
 * `program.current` reads the clock, so its subscription doesn't run again when a scheduled version
 * starts. The page fetches it then (any scheduled start at or before now means the copy is stale) and on
 * "Load current settings". A fetched copy stands until the subscription itself changes.
 */
function useFreshProgramme(subscribed: Current) {
  const convex = useConvex();
  const [fetched, setFetched] = useState<{ over: Current; data: Current } | null>(null);
  const current = fetched?.over === subscribed ? fetched.data : subscribed;
  const refetch = useCallback(async () => {
    const data = await convex.query(api.marketing.program.current, {});
    setFetched({ over: subscribed, data });
  }, [convex, subscribed]);
  const nextStart = Math.min(Infinity, ...current.scheduled.map((plan) => plan.effectiveAt));
  useEffect(() => {
    if (!Number.isFinite(nextStart)) return;
    const timer = setTimeout(() => void refetch().catch(() => undefined), Math.min(Math.max(nextStart - Date.now(), 0), MAX_WAIT_MS));
    return () => clearTimeout(timer);
  }, [nextStart, refetch]);
  return { current, refetch };
}

/**
 * Our own saves: the page shows the newest before the query catches up, and each save builds on the
 * one before it. Saves run one at a time, in order. Once the server has our version, a different version
 * in force there (a scheduled one started) wins over our copy.
 */
function useSaveQueue(server: Base) {
  const [local, setLocal] = useState<Base | null>(null);
  const latest = useRef<Base | null>(null);
  const serverRef = useRef(server);
  useEffect(() => {
    serverRef.current = server;
  }, [server]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const usable = (mine: Base | null, theirs: Base): mine is Base =>
    mine !== null && (mine.version > theirs.version || (mine.version === theirs.version && mine.inForce === theirs.inForce));
  return {
    shown: usable(local, server) ? local : server,
    base: () => (usable(latest.current, serverRef.current) ? latest.current : serverRef.current),
    remember: (next: Base | null) => {
      latest.current = next;
      setLocal(next);
    },
    enqueue: <T,>(run: () => Promise<T>) => {
      const done = queue.current.then(run, run);
      queue.current = done;
      return done;
    },
  };
}

/** A stepper row's save waits for the steps to pause; a newer step replaces the waiting one, and `flush` runs it now. */
function useStepPause() {
  const waiting = useRef<{ timer: ReturnType<typeof setTimeout>; run: () => void } | null>(null);
  const flush = useCallback(() => {
    const entry = waiting.current;
    if (!entry) return;
    clearTimeout(entry.timer);
    waiting.current = null;
    entry.run();
  }, []);
  const later = useCallback((run: () => void) => {
    clearTimeout(waiting.current?.timer);
    waiting.current = { run, timer: setTimeout(flush, STEP_PAUSE_MS) };
  }, [flush]);
  useEffect(() => {
    const pending = waiting;
    return () => clearTimeout(pending.current?.timer);
  }, []);
  return { later, flush };
}

function SettingsPane({ current: subscribed, partners }: { current: Current; partners: Partner[] }) {
  const { current, refetch } = useFreshProgramme(subscribed);
  const saveProgramme = useMutation(api.marketing.program.save);
  const undoSave = useMutation(api.marketing.program.undo);
  const cancelScheduled = useMutation(api.marketing.program.cancelScheduled);
  const status = useSaveStatus();
  const today = resortTodayIso();
  const [edit, setEdit] = useState<Edit | null>(null);
  const [pending, setPending] = useState<RowsContext["pending"]>({ offer: null, type: null, override: null });
  const [staleSave, setStaleSave] = useState(false);
  const [ownVersions, setOwnVersions] = useState<number[]>([]);
  const { shown, base, remember, enqueue } = useSaveQueue({ version: current.version, inForce: current.inForceVersion, settings: current.settings });
  const s = shown.settings;
  const stale = staleSave || (edit !== null && current.version > edit.version && !ownVersions.includes(current.version));
  const partnerName = useCallback((id: string) => partners.find((p) => p._id === id)?.name, [partners]);
  const { later, flush: flushStep } = useStepPause();
  // A link to a section lands on it once the settings have loaded (the browser looked before they rendered).
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (id && Object.values(ANCHORS).includes(id)) document.getElementById(id)?.scrollIntoView({ block: "start" });
  }, []);

  function close() {
    flushStep();
    setEdit(null);
    setPending({ offer: null, type: null, override: null });
  }
  async function reload() {
    try {
      await refetch();
    } catch {
      // The subscription is still there; the next save says so again if it is stale.
    }
    remember(null);
    setStaleSave(false);
    close();
  }

  /**
   * Saves one row: the next document is the latest base with this row changed. Money rows send their
   * reason and start date. Undo cancels the saved version.
   */
  function commit(row: SettingRow, change: (settings: P) => P, opts: { reason?: string; from?: string } = {}) {
    const next = change(base().settings);
    const problem = programmeProblems(next)[0];
    if (problem) {
      setEdit((e) => (e && e.id === row.id ? { ...e, error: problem } : e));
      return Promise.resolve(false);
    }
    const scheduled = opts.from !== undefined && opts.from > today;
    let saved: { version: number; before: Base } | null = null;
    // Each run builds on the newest settings; one that changes nothing by then (the same draft sent twice) is skipped.
    const run = () => (sameValue(change(base().settings), base().settings) ? Promise.resolve(true) : status.run(async () => {
      const before = base();
      try {
        const result = await saveProgramme({
          expectedVersion: before.version,
          expectedInForce: before.inForce,
          settings: change(before.settings),
          ...(opts.reason ? { reason: opts.reason } : {}),
          ...(scheduled ? { effectiveFrom: opts.from } : {}),
        });
        saved = { version: result.version, before };
        setOwnVersions((list) => [result.version, ...list].slice(0, 20));
        remember({ version: result.version, inForce: scheduled ? before.inForce : result.version, settings: scheduled ? before.settings : change(before.settings) });
      } catch (err) {
        if (isStale(err)) setStaleSave(true);
        throw new Error(programmeErrorText(err));
      }
    }, {
      key: row.id,
      what: row.title.toLowerCase(),
      undo: async () => {
        if (!saved) return;
        await undoSave({ version: saved.version });
        remember({ version: saved.version, inForce: saved.before.inForce, settings: saved.before.settings });
      },
    }));
    return enqueue(run);
  }

  /** "Save defaults": the defaults in force, saved unchanged as a version of their own (owner, with a reason). */
  function saveDefaults(reason: string) {
    let saved: { version: number; before: Base } | null = null;
    return enqueue(() => status.run(async () => {
      const before = base();
      try {
        const result = await saveProgramme({
          expectedVersion: before.version, expectedInForce: before.inForce, settings: before.settings, reason, adoptDefaults: true,
        });
        saved = { version: result.version, before };
        setOwnVersions((list) => [result.version, ...list].slice(0, 20));
        remember({ version: result.version, inForce: result.version, settings: before.settings });
      } catch (err) {
        if (isStale(err)) setStaleSave(true);
        throw new Error(programmeErrorText(err));
      }
    }, {
      key: "defaults",
      what: "defaults",
      undo: async () => {
        if (!saved) return;
        await undoSave({ version: saved.version });
        remember({ version: saved.version, inForce: saved.before.inForce, settings: saved.before.settings });
      },
    }));
  }

  async function saveDraft(row: SettingRow, removing = false) {
    if (!edit) return;
    const reason = edit.reason.trim();
    if (row.kind === "money" && !reason) return setEdit({ ...edit, error: REASON_NEEDED });
    if (reason.length > 500) return setEdit({ ...edit, error: "Keep the reason under 500 characters." });
    const change = removing ? row.remove! : (settings: P) => row.put(settings, edit.draft);
    const ok = await commit(row, change, { reason: reason || undefined, from: removing || row.isNew ? today : edit.from });
    if (ok) close();
  }

  const ctx: RowsContext = {
    partners,
    pending,
    add: {
      offer: () => {
        const category = (["stays", "spa", "dining"] as const).find((c) => !s.invites.offers.some((o) => o.category === c));
        if (!category) return;
        const offer = newOffer(category);
        setPending({ offer, type: null, override: null });
        setEdit({ id: `offer:${offer.category}`, draft: offer, reason: "", from: today, error: null, version: current.version });
      },
      type: () => {
        const type = newType();
        setPending({ offer: null, type, override: null });
        setEdit({ id: `type:${type.id}`, draft: type, reason: "", from: today, error: null, version: current.version });
      },
      override: () => {
        const override = newOverride(partners, s);
        if (!override) return;
        setPending({ offer: null, type: null, override });
        setEdit({ id: "override:new", draft: override, reason: "", from: today, error: null, version: current.version });
      },
    },
  };
  const sections = settingSections(s, ctx);
  const canEdit = (row: SettingRow) => (row.kind === "sharing" ? current.canEdit : current.canEditMoney);
  /** Each scheduled change to this row's settings, with only this row's part of it (Payday: schedule and payday apart). */
  const plansFor = (row: SettingRow) => current.scheduled.flatMap((version) => {
    const changes = version.changes.filter((change) => change.from === undefined && row.keys.includes(change.path));
    return changes.length ? [{ ...version, changes }] : [];
  });

  /**
   * Leaving the open row: a text row's draft is saved, or, when it can't be saved, the row stays open
   * with the problem so the draft isn't lost. False keeps the row open.
   */
  function leave() {
    flushStep();
    const was = edit && sections.flatMap((section) => section.rows).find((row) => row.id === edit.id);
    if (!edit || !was?.onBlur || sameValue(edit.draft, was.get(s))) return true;
    const problem = programmeProblems(was.put(base().settings, edit.draft))[0];
    if (problem) {
      setEdit({ ...edit, error: problem });
      return false;
    }
    void commit(was, (settings) => was.put(settings, edit.draft));
    return true;
  }

  function open(row: SettingRow) {
    if (!leave()) return;
    if (row.action) {
      close();
      row.action();
      return;
    }
    if (edit?.id === row.id) return close();
    close();
    setEdit({ id: row.id, draft: row.get(s), reason: "", from: today, error: null, version: current.version });
  }

  function renderRow(row: SettingRow) {
    const value = row.get(s);
    const editable = canEdit(row);
    const plans = row.isNew ? [] : plansFor(row);
    const title = <span data-setting={row.id}>{row.title}</span>;
    const subtitle = row.isNew ? "New · not saved yet" : row.effect(value, s);
    // One line per scheduled change, each with its own ×.
    const planned = plans.length ? (
      <ul className="m-0 grid list-none gap-0.5 p-0">
        {plans.map((plan) => (
          <li key={plan.version} className="flex min-w-0 items-center gap-1 text-xs text-sky-800 dark:text-sky-300">
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">From {shortDate(plan.effectiveFrom)}: {plan.changes.map((c) => c.after).join(" · ")}</span>
            {current.canEditMoney ? (
              <Button size="icon" variant="ghost" className="size-9" aria-label={`Cancel the change planned for ${shortDate(plan.effectiveFrom)}`}
                onClick={() => void status.run(() => cancelScheduled({ version: plan.version }).then(() => undefined), { key: `${row.id}:${plan.version}`, what: `${row.title.toLowerCase()} change` })}>
                <X className="size-4" />
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    ) : undefined;
    const plannedBadge = plans.length === 1 ? `From ${shortDate(plans[0]!.effectiveFrom)}` : plans.length ? `${plans.length} changes planned` : null;
    if (row.toggle) {
      // One control: the row is an on/off button that says its state; the switch only shows it.
      const on = Boolean(value);
      return (
        <Row
          key={row.id} disabled={!editable} pressed={on}
          onClick={() => void commit(row, (settings) => row.put(settings, !row.get(settings)))}
          leading={row.icon} title={title} subtitle={subtitle} meta={<SwitchLook on={on} disabled={!editable} />} controls={planned}
        />
      );
    }
    const isOpen = editable && edit?.id === row.id;
    const draft = isOpen ? edit.draft : value;
    const setDraft = (next: unknown) => {
      setEdit((e) => (e && e.id === row.id ? { ...e, draft: next, error: null } : e));
      if (row.kind === "money" || row.onBlur) return;
      const save = () => void commit(row, (settings) => row.put(settings, next));
      if (row.pause) later(save);
      else save();
    };
    const tone = row.tone?.(value);
    return (
      <Row
        key={row.id}
        open={isOpen}
        disabled={!editable}
        tone={tone}
        onClick={() => open(row)}
        leading={row.icon}
        title={title}
        subtitle={subtitle}
        meta={plannedBadge ? <StatusBadge tone="info" label={plannedBadge} /> : row.meta?.(value, s)}
        controls={planned}
        detail={isOpen && row.edit ? (
          <div
            className="grid gap-3 py-3"
            onBlur={row.onBlur || row.pause ? (event) => {
              if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
              if (row.pause) return flushStep();
              if (sameValue(draft, value)) return;
              void commit(row, (settings) => row.put(settings, draft));
            } : undefined}
          >
            {row.edit(draft, setDraft, s)}
            {stale ? (
              <p role="status" className="text-sm">
                These settings changed · <Button type="button" size="sm" variant="link" className="h-auto p-0" onClick={() => void reload()}>Load current settings</Button>
              </p>
            ) : null}
            {row.kind !== "money" && edit.error ? (
              <p role="alert" className="flex flex-wrap items-center gap-x-2 text-sm text-destructive">
                {edit.error}
                {row.onBlur ? <Button type="button" size="sm" variant="link" className="h-auto p-0" onClick={close}>Discard changes</Button> : null}
              </p>
            ) : null}
            {row.kind === "money" ? (
              <div className="grid gap-2 border-t border-dashed border-border pt-3">
                <ReasonField
                  compact id={`reason-${row.id}`} label="Reason" value={edit.reason} chips={row.chips ?? MONEY_CHIPS} maxLength={500}
                  error={edit.error} onChange={(reason) => setEdit((e) => (e ? { ...e, reason, error: null } : e))}
                />
                <div className="flex flex-wrap items-center gap-2">
                  {!row.isNew ? (
                    <>
                      <span className="text-xs font-medium text-muted-foreground">Starts</span>
                      <DatePicker size="sm" value={edit.from} min={today} max={addDays(today, 365)} aria-label="Starts on"
                        onValueChange={(from) => setEdit((e) => (e ? { ...e, from: from || today } : e))} />
                    </>
                  ) : null}
                  <span className="min-w-0 flex-1 basis-40 text-xs text-muted-foreground">
                    {edit.from > today ? `Bookings made from ${shortDate(edit.from)}` : "Bookings made from now"}; earlier ones keep theirs.
                  </span>
                  <span className="ms-auto flex flex-wrap gap-2">
                    {row.remove && !row.isNew ? (
                      <Button type="button" size="sm" variant="ghost" disabled={stale} onClick={() => void saveDraft(row, true)}>
                        <Trash2 className="size-4" />{row.removeLabel ?? "Remove"}
                      </Button>
                    ) : null}
                    <Button type="button" size="sm" variant="outline" onClick={close}>Cancel</Button>
                    <Button type="button" size="sm" disabled={stale || (!row.isNew && sameValue(draft, value))} onClick={() => void saveDraft(row)}>Save</Button>
                  </span>
                </div>
              </div>
            ) : null}
          </div>
        ) : undefined}
      />
    );
  }

  const scrollTo = (id: string) => document.querySelector(`[data-section="${id}"]`)?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });

  return (
    <div className="grid max-w-3xl min-w-0 gap-5">
      <div className="sticky top-(--strip) z-10 -mx-4 grid gap-1.5 border-b border-border bg-background/95 px-4 pt-1 pb-2 backdrop-blur sm:-mx-6 sm:px-6">
        <PaneHeader
          title="Programme settings"
          description={
            <span className="inline-flex flex-wrap items-center gap-1">
              Money rules count for new bookings only
              <InfoTip label="How changes apply">
                Each money rule asks for a reason and a start date, then saves with five seconds to undo. Bookings made before it starts keep
                the rule they were made with. The rest save as you change them. The owner changes money and programme rules; managers can change
                sharing and the portal.
              </InfoTip>
            </span>
          }
          actions={<SaveStatus {...status.props} />}
        />
        <nav aria-label="Settings sections" className="flex flex-wrap gap-1">
          {[...sections.map((section) => ({ id: section.id, short: section.short })), { id: "history", short: "History" }].map((section) => (
            <Button key={section.id} type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => scrollTo(section.id)}>{section.short}</Button>
          ))}
        </nav>
        {stale && !edit ? (
          <p role="status" className="text-sm">
            These settings changed · <Button type="button" size="sm" variant="link" className="h-auto p-0" onClick={() => void reload()}>Load current settings</Button>
          </p>
        ) : null}
      </div>
      {!current.canEditMoney ? (
        <p className="text-xs text-muted-foreground">
          {current.canEdit ? "You can change sharing and portal rows. The owner changes money and programme rules." : "Read-only: the owner changes these settings."}
        </p>
      ) : null}
      {sections.map((section) => (
        <section key={section.id} id={ANCHORS[section.id]} data-section={section.id} className="grid scroll-mt-28 gap-2">
          <PaneHeader title={section.title} description={section.description} />
          <ul className={LIST}>{section.rows.map(renderRow)}</ul>
        </section>
      ))}
      <section data-section="history" className="grid scroll-mt-28 gap-2">
        <PaneHeader
          title={<span className="inline-flex items-center gap-2"><History aria-hidden className="size-4 text-muted-foreground" />History</span>}
          description="Who changed what, when and why. Newest first."
        />
        <SettingsHistory
          partnerName={partnerName} defaultsInUse={current.defaultsInUse && shown.inForce === current.inForceVersion}
          onSaveDefaults={current.canEditMoney ? saveDefaults : undefined}
        />
      </section>
    </div>
  );
}

/** What a switch shows, for a row that is itself the on/off button (it says its state as pressed). */
function SwitchLook({ on, disabled }: { on: boolean; disabled: boolean }) {
  return (
    <span aria-hidden className={cn("relative inline-flex h-6 w-10 items-center rounded-full", on ? "bg-foreground" : "bg-muted-foreground/70", disabled && "opacity-50")}>
      <span className={cn("absolute left-0.5 size-5 rounded-full bg-background shadow-sm transition-transform motion-reduce:transition-none", on && "translate-x-4")} />
    </span>
  );
}
