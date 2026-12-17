import { useConvex, useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sameValue } from "convex/shared/referralProgram";
import { payProblems, type PayProgramme } from "convex/shared/staffPay/programme";
import { resortTodayIso } from "convex/shared/time";
import { useSaveStatus } from "@/components/ui/save-status";
import { isStalePayProgramme, payErrorText } from "./staff-pay-copy";

type PayProgrammeCurrent = FunctionReturnType<typeof api.services.pay.programme.current>;
export type PayProgrammeEnabled = Extract<PayProgrammeCurrent, { enabled: true }>;

export type ProgrammeToken = {
  version: number;
  inForce: number;
  scheduled: number[];
};

type Base = ProgrammeToken & { programme: PayProgramme };

const MAX_WAIT_MS = 2 ** 31 - 1;

function sameToken(a: ProgrammeToken, b: ProgrammeToken): boolean {
  return (
    a.version === b.version &&
    a.inForce === b.inForce &&
    a.scheduled.length === b.scheduled.length &&
    a.scheduled.every((version, index) => version === b.scheduled[index])
  );
}

function tokenOf(current: PayProgrammeEnabled): ProgrammeToken {
  return {
    version: current.version,
    inForce: current.inForceVersion,
    scheduled: current.scheduled.map((row) => row.version),
  };
}

/**
 * Shared live state, save queue, optimistic copy, stale detection, undo and cancel-scheduled
 * for the staff pay programme settings tabs.
 */
export function usePayProgramme() {
  const subscribed = useQuery(api.services.pay.programme.current, {});
  const convex = useConvex();
  const saveMutation = useMutation(api.services.pay.programme.save);
  const undoMutation = useMutation(api.services.pay.programme.undo);
  const cancelScheduledMutation = useMutation(api.services.pay.programme.cancelScheduled);
  const status = useSaveStatus();

  const [fetched, setFetched] = useState<{ over: PayProgrammeCurrent | undefined; data: PayProgrammeCurrent } | null>(null);
  const current = fetched && fetched.over === subscribed ? fetched.data : subscribed;
  const enabledCurrent = current && current.enabled ? current : null;

  const refetch = useCallback(async () => {
    if (typeof convex?.query !== "function") return;
    const data = await convex.query(api.services.pay.programme.current, {});
    setFetched({ over: subscribed, data });
  }, [convex, subscribed]);

  // Refetch once a scheduled version's effectiveAt arrives, since the query reads the clock.
  const nextStart = useMemo(() => {
    if (!enabledCurrent || enabledCurrent.scheduled.length === 0) return Infinity;
    return Math.min(...enabledCurrent.scheduled.map((row) => row.effectiveAt));
  }, [enabledCurrent]);

  useEffect(() => {
    if (!Number.isFinite(nextStart)) return;
    // A scheduled start can be further away than one browser timer can represent.
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      const remaining = nextStart - Date.now();
      timer = setTimeout(() => {
        if (remaining > MAX_WAIT_MS) schedule();
        else void refetch().catch(() => undefined);
      }, Math.min(Math.max(remaining, 0), MAX_WAIT_MS));
    }
    schedule();
    return () => clearTimeout(timer);
  }, [nextStart, refetch]);

  const serverBase = useMemo<Base | null>(
    () => (enabledCurrent ? { ...tokenOf(enabledCurrent), programme: enabledCurrent.programme } : null),
    [enabledCurrent],
  );

  const [local, setLocal] = useState<Base | null>(null);
  const latestRef = useRef<Base | null>(null);
  const serverRef = useRef<Base | null>(serverBase);
  useEffect(() => {
    serverRef.current = serverBase;
  }, [serverBase]);

  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  const [staleSave, setStaleSave] = useState(false);
  const [ownVersions, setOwnVersions] = useState<number[]>([]);

  const isLocalUsable = (mine: Base | null, theirs: Base | null): mine is Base => {
    if (!mine || !theirs) return false;
    return mine.version > theirs.version || (mine.version === theirs.version && sameToken(mine, theirs));
  };

  const shown = serverBase ? (isLocalUsable(local, serverBase) ? local : serverBase) : null;

  const getBase = useCallback((): Base | null => {
    const theirs = serverRef.current;
    if (!theirs) return null;
    return isLocalUsable(latestRef.current, theirs) ? latestRef.current : theirs;
  }, []);

  const remember = useCallback((next: Base | null) => {
    latestRef.current = next;
    setLocal(next);
  }, []);

  const enqueue = useCallback(<T,>(run: () => Promise<T>): Promise<T> => {
    const done = queueRef.current.then(run, run);
    queueRef.current = done;
    return done;
  }, []);

  const reload = useCallback(async () => {
    try {
      await refetch();
    } catch {
      // Keep the subscription if manual refetch fails.
    }
    remember(null);
    setStaleSave(false);
  }, [refetch, remember]);

  /**
   * True when the server changed externally since `opened` was captured for an active draft.
   * Ignores our own instant saves only when the draft's exact opening token still matches
   * or wasn't altered by another editor.
   */
  const isDraftStale = useCallback(
    (opened: ProgrammeToken | null): boolean => {
      if (staleSave) return true;
      if (!opened || !serverBase) return false;
      if (sameToken(opened, serverBase)) return false;
      return !ownVersions.includes(serverBase.version);
    },
    [ownVersions, serverBase, staleSave],
  );

  /**
   * Saves an instant programme change against the newest base, with 5-second Undo via `programme.undo`.
   */
  const commitInstant = useCallback(
    (
      change: (programme: PayProgramme) => PayProgramme,
      opts: { key: string; what: string; onError?: (message: string) => void },
    ): Promise<boolean> => {
      const currentBase = getBase();
      if (!currentBase) return Promise.resolve(false);
      const preview = change(currentBase.programme);
      const problem = payProblems(preview)[0];
      if (problem) {
        opts.onError?.(problem);
        return Promise.resolve(false);
      }
      let saved: { version: number; before: Base } | null = null;
      const run = () => {
        const before = getBase();
        if (!before) return Promise.resolve(false);
        const nextProgramme = change(before.programme);
        if (sameValue(nextProgramme, before.programme)) return Promise.resolve(true);
        const nextProblem = payProblems(nextProgramme)[0];
        if (nextProblem) {
          opts.onError?.(nextProblem);
          return Promise.resolve(false);
        }
        return status.run(
          async () => {
            try {
              const result = await saveMutation({
                expectedVersion: before.version,
                expectedInForce: before.inForce,
                expectedScheduled: before.scheduled,
                programme: nextProgramme,
              });
              saved = { version: result.version, before };
              setOwnVersions((list) => [result.version, ...list].slice(0, 20));
              remember({
                version: result.version,
                inForce: result.version,
                scheduled: before.scheduled,
                programme: nextProgramme,
              });
            } catch (err) {
              if (isStalePayProgramme(err)) setStaleSave(true);
              const message = payErrorText(err);
              opts.onError?.(message);
              throw new Error(message);
            }
          },
          {
            key: opts.key,
            what: opts.what,
            undo: async () => {
              if (!saved) return;
              await undoMutation({ version: saved.version });
              remember({
                version: saved.version,
                inForce: saved.before.inForce,
                scheduled: saved.before.scheduled,
                programme: saved.before.programme,
              });
              void refetch().catch(() => undefined);
            },
          },
        );
      };
      return enqueue(run);
    },
    [enqueue, getBase, refetch, remember, saveMutation, status, undoMutation],
  );

  /**
   * Saves a money change (rates, overrides, level groupId, challenge bonus, or structural add/remove).
   * Preserves the caller's captured `expectedToken` so a stale draft never overwrites concurrent edits.
   */
  const commitMoney = useCallback(
    async (
      change: (programme: PayProgramme) => PayProgramme,
      opts: {
        key: string;
        what: string;
        reason: string;
        effectiveFrom?: string;
        expectedToken?: ProgrammeToken;
        baseProgramme?: PayProgramme;
      },
    ): Promise<{ ok: true; version: number } | { ok: false; error: string; stale: boolean }> => {
      const currentBase = getBase();
      if (!currentBase) return { ok: false, error: "Pay settings are still loading.", stale: false };
      const reason = opts.reason.trim();
      if (!reason) return { ok: false, error: "Add a reason before saving.", stale: false };
      const sourceProgramme = opts.baseProgramme ?? currentBase.programme;
      const nextProgramme = change(sourceProgramme);
      const problem = payProblems(nextProgramme)[0];
      if (problem) return { ok: false, error: problem, stale: false };

      const token = opts.expectedToken ?? {
        version: currentBase.version,
        inForce: currentBase.inForce,
        scheduled: currentBase.scheduled,
      };
      const today = resortTodayIso();
      const isFuture = opts.effectiveFrom !== undefined && opts.effectiveFrom > today;
      let saved: { version: number; before: Base } | null = null;
      let failure: { error: string; stale: boolean } | null = null;

      const ok = await enqueue(() =>
        status.run(
          async () => {
            const before = getBase() ?? currentBase;
            try {
              const result = await saveMutation({
                expectedVersion: token.version,
                expectedInForce: token.inForce,
                expectedScheduled: token.scheduled,
                programme: nextProgramme,
                reason,
                ...(opts.effectiveFrom ? { effectiveFrom: opts.effectiveFrom } : {}),
              });
              saved = { version: result.version, before };
              setOwnVersions((list) => [result.version, ...list].slice(0, 20));
              if (isFuture) {
                remember({
                  version: result.version,
                  inForce: before.inForce,
                  scheduled: [...before.scheduled, result.version],
                  programme: before.programme,
                });
                void refetch().catch(() => undefined);
              } else {
                remember({
                  version: result.version,
                  inForce: result.version,
                  scheduled: before.scheduled,
                  programme: nextProgramme,
                });
              }
            } catch (err) {
              const stale = isStalePayProgramme(err);
              if (stale) setStaleSave(true);
              const message = payErrorText(err);
              failure = { error: message, stale };
              throw new Error(message);
            }
          },
          {
            key: opts.key,
            what: opts.what,
            undo: async () => {
              if (!saved) return;
              await undoMutation({ version: saved.version });
              remember({
                version: saved.version,
                inForce: saved.before.inForce,
                scheduled: saved.before.scheduled,
                programme: saved.before.programme,
              });
              void refetch().catch(() => undefined);
            },
          },
        ),
      );

      if (ok && saved) return { ok: true, version: (saved as { version: number }).version };
      const failed = failure as { error: string; stale: boolean } | null;
      return { ok: false, error: failed?.error ?? "Couldn’t save. Try again.", stale: failed?.stale ?? false };
    },
    [enqueue, getBase, refetch, remember, saveMutation, status, undoMutation],
  );

  const cancelScheduled = useCallback(
    async (version: number): Promise<boolean> => {
      const ok = await status.run(
        async () => {
          try {
            await cancelScheduledMutation({ version });
            const before = getBase();
            if (before) {
              remember({
                ...before,
                scheduled: before.scheduled.filter((v) => v !== version),
              });
            }
            void refetch().catch(() => undefined);
          } catch (err) {
            throw new Error(payErrorText(err, "Couldn’t cancel the scheduled change."));
          }
        },
        { key: `cancel:${version}`, what: "scheduled change" },
      );
      return ok;
    },
    [cancelScheduledMutation, getBase, refetch, remember, status],
  );

  return {
    loading: current === undefined,
    enabled: Boolean(enabledCurrent),
    current: enabledCurrent,
    programme: shown?.programme ?? null,
    token: shown ? { version: shown.version, inForce: shown.inForce, scheduled: shown.scheduled } : null,
    status,
    staleSave,
    isDraftStale,
    reload,
    commitInstant,
    commitMoney,
    cancelScheduled,
  };
}
