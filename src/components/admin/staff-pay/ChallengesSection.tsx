import * as ToggleGroupPrimitive from "@radix-ui/react-toggle-group";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { sameValue } from "convex/shared/referralProgram";
import { firstOfNextMonth } from "convex/shared/staffPay/plans";
import {
  CHALLENGE_METRICS,
  METRIC_META,
  type Challenge,
  type MetricId,
  type PayProgramme,
} from "convex/shared/staffPay/programme";
import { resortTodayIso } from "convex/shared/time";
import { Check, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { Row } from "@/components/ui/layout/row";
import { QuantityStepper } from "@/components/ui/quantity-stepper";
import { ReasonField } from "@/components/ui/reason-field";
import { SelectField } from "@/components/ui/select-field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  CHALLENGE_REASON_CHIPS,
  LIST,
  baht,
  challengeSummary,
  currentAndNextMonths,
  defaultMetricCondition,
  fullDate,
  metricStepperBounds,
  monthYearLabel,
  slugId,
} from "./staff-pay-copy";
import type { ProgrammeToken } from "./use-pay-programme";

const MIN_BONUS_SATANG = 10_000; // ฿100
const MAX_BONUS_SATANG = 10_000_000; // ฿100,000
const BONUS_STEP_SATANG = 10_000; // ฿100
const DEFAULT_BONUS_SATANG = 100_000; // ฿1,000

type ChallengeDraft = {
  isNew: boolean;
  challenge: Challenge;
  reason: string;
  error: string | null;
  token: ProgrammeToken;
  baseProgramme: PayProgramme;
};

type RemoveChallengeConfirm = {
  challengeId: string;
  reason: string;
  error: string | null;
  token: ProgrammeToken;
  baseProgramme: PayProgramme;
};

type CommitInstantFn = (
  change: (p: PayProgramme) => PayProgramme,
  opts: {
    key: string;
    what: string;
    onError?: (msg: string) => void;
    onSaved?: (saved: { token: ProgrammeToken; programme: PayProgramme }) => void;
  },
) => Promise<boolean>;

type CommitMoneyFn = (
  change: (p: PayProgramme) => PayProgramme,
  opts: {
    key: string;
    what: string;
    reason: string;
    effectiveFrom?: string;
    expectedToken?: ProgrammeToken;
    baseProgramme?: PayProgramme;
  },
) => Promise<{ ok: true; version: number } | { ok: false; error: string; stale: boolean }>;

/** Monthly challenges for the current and next month (plus any other saved challenges). */
export function ChallengesSection({
  programme,
  token,
  stale: staleSave,
  commitInstant,
  commitMoney,
}: {
  programme: PayProgramme;
  token: ProgrammeToken;
  stale: boolean;
  commitInstant: CommitInstantFn;
  commitMoney: CommitMoneyFn;
}) {
  const team = useQuery(api.services.pay.plans.team, { includeArchived: true });
  const today = resortTodayIso();
  const [thisMonth, nextMonth] = currentAndNextMonths(today);

  const [openId, setOpenId] = useState<string | null>(null);
  const [draft, setDraft] = useState<ChallengeDraft | null>(null);
  const [removeConfirm, setRemoveConfirm] = useState<RemoveChallengeConfirm | null>(null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);

  const original = draft && !draft.isNew ? programme.challenges.find((c) => c.id === draft.challenge.id) : null;
  const dirty = Boolean(
    removeConfirm ||
      (draft && (draft.isNew || (original && !sameValue(draft.challenge, original)))),
  );
  const { confirmDiscard } = useUnsavedGuard(dirty);
  const stale = staleSave || Boolean(draft && !sameValue(draft.token, token));

  const staffName = (id: string) => team?.find((member) => member.staffId === id)?.name;

  // Show current and next month challenges first; keep any other saved months visible so nothing is hidden.
  const shownChallenges = [...programme.challenges].sort((a, b) => {
    const rank = (m: string) => (m === thisMonth ? 0 : m === nextMonth ? 1 : 2);
    return rank(a.month) - rank(b.month) || a.month.localeCompare(b.month) || a.title.localeCompare(b.title);
  });

  async function openChallenge(challenge: Challenge) {
    if (saving || !(await confirmDiscard())) return;
    if (openId === challenge.id) {
      setOpenId(null);
      setDraft(null);
      setRemoveConfirm(null);
      return;
    }
    setOpenId(challenge.id);
    setRemoveConfirm(null);
    setDraft({
      isNew: false,
      challenge: structuredClone(challenge),
      reason: "",
      error: null,
      token,
      baseProgramme: programme,
    });
  }

  function startAdding() {
    setOpenId(null);
    setRemoveConfirm(null);
    setDraft({
      isNew: true,
      challenge: {
        id: slugId("challenge", programme.challenges.map((c) => c.id)),
        month: thisMonth,
        title: "",
        metric: "packagesSold",
        target: 5,
        amount: DEFAULT_BONUS_SATANG,
        who: { kind: "everyone" },
        mode: "each",
      },
      reason: "",
      error: null,
      token,
      baseProgramme: programme,
    });
  }

  function updateDraftChallenge(patch: Partial<Challenge>) {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = { ...prev.challenge, ...patch };
      if (patch.metric && !METRIC_META[patch.metric].additive && next.mode === "team") {
        next.mode = "each";
      }
      return { ...prev, challenge: next, error: null };
    });
  }

  async function saveDraft() {
    if (!draft) return;
    const trimmedTitle = draft.challenge.title.trim();
    if (!trimmedTitle || trimmedTitle.length > 40) {
      setDraft({ ...draft, error: "Enter a challenge title of 1–40 characters." });
      return;
    }
    if (draft.challenge.who.kind === "people" && draft.challenge.who.staffIds.length === 0) {
      setDraft({ ...draft, error: "Pick at least one person, or switch to Everyone." });
      return;
    }

    const nextChallenge: Challenge = {
      ...draft.challenge,
      id: draft.isNew ? slugId(trimmedTitle, programme.challenges.map((c) => c.id)) : draft.challenge.id,
      title: trimmedTitle,
    };

    setSaving(true);
    try {
      if (draft.isNew) {
        if (!draft.reason.trim()) {
          setDraft({ ...draft, error: "Add a reason for this bonus." });
          return;
        }
        const res = await commitMoney(
          (p) => ({ ...p, challenges: [...p.challenges, nextChallenge] }),
          {
            key: `challenge-add:${nextChallenge.id}`,
            what: `${trimmedTitle} challenge`,
            reason: draft.reason,
            expectedToken: draft.token,
            baseProgramme: draft.baseProgramme,
          },
        );
        if (res.ok) {
          setDraft(null);
          setOpenId(null);
        } else {
          setDraft((prev) => (prev ? { ...prev, error: res.error } : null));
        }
        return;
      }

      if (!original) return;
      const { amount: origAmount, ...origDetails } = original;
      const { amount: nextAmount, ...nextDetails } = nextChallenge;
      const detailsChanged = !sameValue(origDetails, nextDetails);
      const amountChanged = origAmount !== nextAmount;

      if (!detailsChanged && !amountChanged) {
        setDraft(null);
        setOpenId(null);
        return;
      }

      if (amountChanged && !draft.reason.trim()) {
        setDraft({ ...draft, error: "Add a reason for changing the bonus amount." });
        return;
      }

      // Separate detail (instant) and bonus (money) saves so they never collide as a mixed save.
      let baseProg = draft.baseProgramme;
      let expectedTok = draft.token;

      if (detailsChanged) {
        let instantError: string | null = null;
        let savedState: { token: ProgrammeToken; programme: PayProgramme } | null = null;
        const ok = await commitInstant(
          (p) => ({
            ...p,
            challenges: p.challenges.map((c) =>
              c.id === nextChallenge.id ? { ...nextDetails, amount: origAmount } : c,
            ),
          }),
          {
            key: `challenge-details:${nextChallenge.id}`,
            what: `${trimmedTitle} challenge`,
            onError: (msg) => {
              instantError = msg;
            },
            onSaved: (saved) => {
              savedState = saved;
            },
          },
        );
        if (!ok) {
          setDraft((prev) => (prev ? { ...prev, error: instantError ?? "Couldn’t save challenge." } : null));
          return;
        }
        if (savedState) {
          const nextSaved = savedState as { token: ProgrammeToken; programme: PayProgramme };
          baseProg = nextSaved.programme;
          expectedTok = nextSaved.token;
          setDraft((prev) => (prev ? { ...prev, token: nextSaved.token, baseProgramme: nextSaved.programme } : null));
        }
      }

      if (amountChanged) {
        const effectiveFrom = nextChallenge.month === nextMonth ? firstOfNextMonth(today) : today;
        const res = await commitMoney(
          (p) => ({
            ...p,
            challenges: p.challenges.map((c) =>
              c.id === nextChallenge.id ? { ...c, amount: nextAmount } : c,
            ),
          }),
          {
            key: `challenge-bonus:${nextChallenge.id}`,
            what: `${trimmedTitle} bonus`,
            reason: draft.reason,
            effectiveFrom,
            expectedToken: expectedTok,
            baseProgramme: baseProg,
          },
        );
        if (!res.ok) {
          setDraft((prev) => (prev ? { ...prev, error: res.error } : null));
          return;
        }
      }

      setDraft(null);
      setOpenId(null);
    } finally {
      setSaving(false);
    }
  }

  async function confirmRemove(challenge: Challenge) {
    if (!removeConfirm || removeConfirm.challengeId !== challenge.id || removing) return;
    if (!removeConfirm.reason.trim()) {
      setRemoveConfirm({ ...removeConfirm, error: "Add a reason before removing this challenge." });
      return;
    }
    setRemoving(true);
    try {
      const res = await commitMoney(
        (p) => ({ ...p, challenges: p.challenges.filter((c) => c.id !== challenge.id) }),
        {
          key: `challenge-remove:${challenge.id}`,
          what: `${challenge.title} challenge`,
          reason: removeConfirm.reason,
          expectedToken: removeConfirm.token,
          baseProgramme: removeConfirm.baseProgramme,
        },
      );
      if (res.ok) {
        setRemoveConfirm(null);
        setDraft(null);
        setOpenId(null);
      } else {
        setRemoveConfirm((prev) => (prev ? { ...prev, error: res.error } : null));
      }
    } finally {
      setRemoving(false);
    }
  }

  function renderEditor(currentDraft: ChallengeDraft, savedChallenge: Challenge | null) {
    const c = currentDraft.challenge;
    const additive = METRIC_META[c.metric].additive;
    const targetBounds = metricStepperBounds(c.metric, true);
    const amountChanged = currentDraft.isNew || (savedChallenge !== null && c.amount !== savedChallenge.amount);
    const detailsChanged =
      currentDraft.isNew ||
      (savedChallenge !== null &&
        !sameValue({ ...c, amount: 0 }, { ...savedChallenge, amount: 0 }));
    const needsReason = amountChanged;
    const monthChoices = [thisMonth, nextMonth];
    if (!monthChoices.includes(c.month)) monthChoices.push(c.month);

    const confirmingRemove = savedChallenge && removeConfirm?.challengeId === savedChallenge.id ? removeConfirm : null;

    return (
      <div className="grid max-w-[760px] gap-4 py-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid content-start gap-1.5">
            <label htmlFor={`challenge-title-${c.id}`} className="text-xs font-medium text-muted-foreground">
              Title
            </label>
            <Input
              id={`challenge-title-${c.id}`}
              placeholder="e.g. Sell 5 packages"
              maxLength={40}
              value={c.title}
              onChange={(event) => updateDraftChallenge({ title: event.target.value })}
            />
          </div>

          <div className="grid content-start gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Month</span>
            <ToggleGroup<string>
              variant="segmented"
              tone="subtle"
              sizing="fit"
              value={c.month}
              onValueChange={(month) => updateDraftChallenge({ month })}
              aria-label="Challenge month"
            >
              {monthChoices.map((month) => (
                <ToggleGroupItem key={month} value={month}>{monthYearLabel(month)}</ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>

          <div className="grid content-start gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Metric</span>
            <SelectField
              aria-label="Challenge metric"
              value={c.metric}
              onValueChange={(nextMetric) => {
                const metric = nextMetric as MetricId;
                const starter = defaultMetricCondition(metric).value;
                updateDraftChallenge({ metric, target: Math.max(metricStepperBounds(metric, true).min, starter) });
              }}
              options={[
                ...CHALLENGE_METRICS,
                ...((CHALLENGE_METRICS as readonly MetricId[]).includes(c.metric) ? [] : [c.metric]),
              ].map((id) => ({ value: id, label: METRIC_META[id].label }))}
            />
          </div>

          <div className="grid content-start gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Target</span>
            <QuantityStepper
              value={c.target}
              min={targetBounds.min}
              max={targetBounds.max}
              step={targetBounds.step}
              formatValue={targetBounds.format}
              onChange={(target) => updateDraftChallenge({ target })}
              decreaseLabel="Lower target"
              increaseLabel="Raise target"
              limitMessage={targetBounds.limitMessage}
            />
          </div>

          <div className="grid content-start gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Bonus</span>
            <QuantityStepper
              value={c.amount}
              min={MIN_BONUS_SATANG}
              max={MAX_BONUS_SATANG}
              step={BONUS_STEP_SATANG}
              formatValue={baht}
              onChange={(amount) => updateDraftChallenge({ amount })}
              decreaseLabel="Lower bonus"
              increaseLabel="Raise bonus"
              limitMessage="฿100,000 at most"
            />
          </div>

          <div className="grid content-start gap-1.5">
            <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
              Mode
              {!additive ? (
                <InfoTip label="Why team mode is unavailable">
                  Team total works only for sales and counts.
                </InfoTip>
              ) : null}
            </span>
            <ToggleGroup<"each" | "team">
              variant="segmented"
              tone="subtle"
              sizing="fit"
              value={c.mode}
              onValueChange={(mode) => {
                if (mode === "team" && !additive) return;
                updateDraftChallenge({ mode });
              }}
              aria-label="Challenge mode"
            >
              <ToggleGroupItem value="each">Each person</ToggleGroupItem>
              <ToggleGroupItem value="team" disabled={!additive}>Team total</ToggleGroupItem>
            </ToggleGroup>
          </div>
        </div>

        <div className="grid gap-2">
          <span className="text-xs font-medium text-muted-foreground">Who</span>
          <ToggleGroup<"everyone" | "people">
            variant="segmented"
            tone="subtle"
            sizing="fit"
            value={c.who.kind}
            onValueChange={(kind) =>
              updateDraftChallenge({
                who: kind === "everyone" ? { kind: "everyone" } : { kind: "people", staffIds: c.who.kind === "people" ? c.who.staffIds : [] },
              })
            }
            aria-label="Challenge participants"
          >
            <ToggleGroupItem value="everyone">Everyone</ToggleGroupItem>
            <ToggleGroupItem value="people">Chosen people</ToggleGroupItem>
          </ToggleGroup>

          {c.who.kind === "people" ? (
            (() => {
              const selectedIds = new Set(c.who.staffIds);
              const visibleTeam = team?.filter((member) => member.status === "active" || selectedIds.has(member.staffId));
              return visibleTeam === undefined ? (
                <p className="text-xs text-muted-foreground">Loading team…</p>
              ) : visibleTeam.length === 0 ? (
                <p className="text-xs text-muted-foreground">No active staff found.</p>
              ) : (
                <ToggleGroupPrimitive.Root
                  type="multiple"
                  aria-label="Choose staff for challenge"
                  value={c.who.staffIds}
                  onValueChange={(values) =>
                    updateDraftChallenge({ who: { kind: "people", staffIds: values as Id<"staff">[] } })
                  }
                  className="-mx-1 flex flex-wrap"
                >
                  {visibleTeam.map((member) => {
                    const firstName = member.name.split(" ")[0] ?? member.name;
                    const label = member.status === "active" ? member.name : `${member.name} (archived)`;
                    return (
                      <ToggleGroupPrimitive.Item
                        key={member.staffId}
                        value={member.staffId}
                        aria-label={label}
                        className="group/pick grid w-[4.75rem] content-start justify-items-center gap-1 rounded-lg px-1 py-2 text-center transition-colors outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring data-[state=on]:bg-muted motion-reduce:transition-none"
                      >
                        <span className="relative">
                          <StaffAvatar
                            staff={{ name: member.name, color: member.color, avatarUrl: member.avatarUrl ?? undefined }}
                            className="size-10 text-sm"
                          />
                          <span
                            aria-hidden
                            className="absolute -end-1 -bottom-1 hidden size-4.5 place-items-center rounded-full bg-primary text-primary-foreground ring-2 ring-background group-data-[state=on]/pick:grid"
                          >
                            <Check className="size-2.5" strokeWidth={3} />
                          </span>
                        </span>
                        <span className="w-full truncate text-xs font-medium">{firstName}</span>
                      </ToggleGroupPrimitive.Item>
                    );
                  })}
                </ToggleGroupPrimitive.Root>
              );
            })()
          ) : null}
        </div>

        {needsReason ? (
          <div className="grid gap-2 border-t border-dashed border-border pt-3">
            {!currentDraft.isNew && c.month === nextMonth ? (
              <p className="text-xs text-muted-foreground">
                Bonus change starts {fullDate(firstOfNextMonth(today))} (shown under Scheduled changes until then).
              </p>
            ) : null}
            <ReasonField
              compact
              id={`challenge-reason-${c.id}`}
              label="Reason"
              value={currentDraft.reason}
              chips={CHALLENGE_REASON_CHIPS}
              maxLength={500}
              error={currentDraft.error}
              onChange={(reason) => setDraft((prev) => (prev ? { ...prev, reason, error: null } : null))}
            />
          </div>
        ) : currentDraft.error ? (
          <p role="alert" className="text-xs text-destructive">{currentDraft.error}</p>
        ) : null}

        {stale && !saving ? (
          <p role="status" className="text-sm text-amber-800 dark:text-amber-300">
            Pay settings changed. Cancel this edit and open the challenge again to see the latest settings.
          </p>
        ) : null}
        {confirmingRemove && savedChallenge ? (
          <div className="grid gap-3 border-t border-dashed border-border pt-3">
            <p className="text-xs text-muted-foreground">Removing a challenge applies today and is recorded in History.</p>
            <ReasonField
              compact
              id={`challenge-remove-reason-${savedChallenge.id}`}
              label="Reason"
              value={confirmingRemove.reason}
              chips={CHALLENGE_REASON_CHIPS}
              maxLength={500}
              error={confirmingRemove.error}
              onChange={(reason) => setRemoveConfirm((prev) => (prev ? { ...prev, reason, error: null } : null))}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={!confirmingRemove.reason.trim() || stale || removing}
                onClick={() => void confirmRemove(savedChallenge)}
              >
                {removing ? "Removing…" : "Confirm removal"}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={removing} onClick={() => setRemoveConfirm(null)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <Button
              type="button"
              size="sm"
              disabled={
                saving ||
                stale ||
                !c.title.trim() ||
                (!detailsChanged && !amountChanged) ||
                (needsReason && !currentDraft.reason.trim())
              }
              onClick={() => void saveDraft()}
            >
              {saving ? "Saving…" : currentDraft.isNew ? "Save challenge" : amountChanged ? "Save bonus" : "Save challenge"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setDraft(null);
                setOpenId(null);
                setRemoveConfirm(null);
              }}
            >
              Discard
            </Button>
            {savedChallenge ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="ms-auto"
                onClick={() =>
                  setRemoveConfirm({
                    challengeId: savedChallenge.id,
                    reason: "",
                    error: null,
                    token,
                    baseProgramme: programme,
                  })
                }
              >
                <Trash2 aria-hidden className="size-4" />
                Remove
              </Button>
            ) : null}
          </div>
        )}
      </div>
    );
  }

  return (
    <section className="grid gap-2" aria-label="Monthly challenges">
      <h3 className="text-sm font-semibold">Monthly challenges</h3>
      {shownChallenges.length === 0 && !draft?.isNew ? (
        <p className="text-sm text-muted-foreground">No monthly challenges yet.</p>
      ) : (
        <ul className={LIST}>
          {shownChallenges.map((challenge) => {
            const isOpen = openId === challenge.id && draft && !draft.isNew && draft.challenge.id === challenge.id;
            return (
              <Row
                key={challenge.id}
                open={Boolean(isOpen)}
                onClick={() => void openChallenge(challenge)}
                title={challenge.title}
                subtitle={challengeSummary(challenge, staffName)}
                meta={<StatusBadge plain tone="info" label={monthYearLabel(challenge.month)} />}
                detail={isOpen && draft ? renderEditor(draft, challenge) : undefined}
              />
            );
          })}
          {draft?.isNew ? (
            <li className="px-3 sm:px-4">{renderEditor(draft, null)}</li>
          ) : null}
        </ul>
      )}
      {!draft?.isNew ? (
        <div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="-ms-3"
            disabled={programme.challenges.length >= 50 || dirty || saving}
            onClick={startAdding}
          >
            <Plus aria-hidden className="size-4" />
            Add a challenge
          </Button>
        </div>
      ) : null}
    </section>
  );
}
