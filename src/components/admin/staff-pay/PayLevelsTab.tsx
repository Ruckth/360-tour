import { addDays } from "convex/shared/dates";
import { firstOfNextMonth } from "convex/shared/staffPay/plans";
import {
  SYSTEM_GROUP_ID,
  type Level,
  type Metal,
  type PayProgramme,
} from "convex/shared/staffPay/programme";
import { resortTodayIso } from "convex/shared/time";
import { ArrowDown, ArrowUp, CalendarCheck, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { Row } from "@/components/ui/layout/row";
import { QuantityStepper } from "@/components/ui/quantity-stepper";
import { ReasonField } from "@/components/ui/reason-field";
import { SelectField } from "@/components/ui/select-field";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { LevelMedal } from "./LevelMedal";
import { PayProgrammeFooter, PayTabBar } from "./PayProgrammeFooter";
import {
  GROUP_REASON_CHIPS,
  LIST,
  METAL_OPTIONS,
  baht,
  fullDate,
  groupName,
  monthOnlyLabel,
  peopleCount,
  slugId,
} from "./staff-pay-copy";
import { usePayProgramme, type ProgrammeToken } from "./use-pay-programme";

const MAX_SALARY_SATANG = 20_000_000; // ฿200,000
const SALARY_STEP_SATANG = 50_000; // ฿500
const DEFAULT_NEW_SALARY = 1_500_000; // ฿15,000

type GroupDraft = {
  levelId: string;
  groupId: string;
  effectiveFrom: string;
  reason: string;
  error: string | null;
  token: ProgrammeToken;
  baseProgramme: PayProgramme;
};

type NewLevelDraft = {
  name: string;
  metal: Metal;
  salary: number;
  groupId: string;
  error: string | null;
};

/** Staff bookings › Pay › Levels: ladder of steps with suggested salary and default commission group. */
export function PayLevelsTab() {
  const pay = usePayProgramme();
  const today = resortTodayIso();
  const nextFirst = firstOfNextMonth(today);

  const [openId, setOpenId] = useState<string | null>(null);
  const [nameEdits, setNameEdits] = useState<Record<string, string>>({});
  const [nameError, setNameError] = useState<Record<string, string>>({});
  const [groupDraft, setGroupDraft] = useState<GroupDraft | null>(null);
  const [adding, setAdding] = useState<NewLevelDraft | null>(null);
  const [savingGroup, setSavingGroup] = useState(false);
  const [savingNew, setSavingNew] = useState(false);

  const programme = pay.programme;
  const hasDirtyName = Boolean(
    programme &&
      Object.entries(nameEdits).some(([id, value]) => {
        const level = programme.levels.find((l) => l.id === id);
        return level !== undefined && value.trim() !== level.name;
      }),
  );
  const hasDirtyGroup = Boolean(
    programme &&
      groupDraft &&
      programme.levels.find((l) => l.id === groupDraft.levelId)?.groupId !== groupDraft.groupId,
  );
  const hasDirtyNew = Boolean(adding && adding.name.trim().length > 0);
  const { confirmDiscard } = useUnsavedGuard(hasDirtyGroup || hasDirtyName);
  useUnsavedGuard(hasDirtyNew);

  if (pay.loading) {
    return <Spinner label="Loading levels" />;
  }
  if (!pay.enabled || !pay.current || !programme || !pay.token) {
    return null;
  }

  const activeCurrent = pay.current;
  const activeToken = pay.token;
  const nonSystemGroups = programme.groups.filter((g) => !g.system);
  const stale = pay.isDraftStale(groupDraft?.token ?? null);

  function groupChoicesFor(currentGroupId: string) {
    const list = nonSystemGroups.length ? [...nonSystemGroups] : [...programme!.groups];
    if (!list.some((g) => g.id === currentGroupId)) {
      const current = programme!.groups.find((g) => g.id === currentGroupId);
      if (current) list.unshift(current);
    }
    return list;
  }

  function updateLevelInstant(levelId: string, patch: Partial<Pick<Level, "name" | "metal" | "salary">>, what: string) {
    void pay.commitInstant(
      (p) => ({
        ...p,
        levels: p.levels.map((l) => (l.id === levelId ? { ...l, ...patch } : l)),
      }),
      {
        key: `level:${levelId}:${what}`,
        what,
        onError: (msg) => {
          if (patch.name !== undefined) setNameError((e) => ({ ...e, [levelId]: msg }));
        },
        onSaved: (saved) => {
          setGroupDraft((prev) => (prev ? { ...prev, token: saved.token, baseProgramme: saved.programme } : null));
        },
      },
    );
  }

  function commitName(level: Level) {
    const raw = nameEdits[level.id];
    if (raw === undefined) return;
    const trimmed = raw.trim();
    if (trimmed === level.name) {
      setNameEdits((prev) => {
        const next = { ...prev };
        delete next[level.id];
        return next;
      });
      setNameError((prev) => {
        const next = { ...prev };
        delete next[level.id];
        return next;
      });
      return;
    }
    if (!trimmed || trimmed.length > 40) {
      setNameError((prev) => ({ ...prev, [level.id]: "Enter a level name of 1–40 characters." }));
      return;
    }
    setNameError((prev) => {
      const next = { ...prev };
      delete next[level.id];
      return next;
    });
    updateLevelInstant(level.id, { name: trimmed }, `${level.name} name`);
    setNameEdits((prev) => {
      const next = { ...prev };
      delete next[level.id];
      return next;
    });
  }

  function reorderLevel(levelId: string, name: string, delta: -1 | 1) {
    void pay.commitInstant(
      (p) => {
        const index = p.levels.findIndex((l) => l.id === levelId);
        const target = index + delta;
        if (index < 0 || target < 0 || target >= p.levels.length) return p;
        const next = [...p.levels];
        const [item] = next.splice(index, 1);
        if (!item) return p;
        next.splice(target, 0, item);
        return { ...p, levels: next };
      },
      {
        key: `level-order:${levelId}`,
        what: `${name} order`,
        onSaved: (saved) => {
          setGroupDraft((prev) => (prev ? { ...prev, token: saved.token, baseProgramme: saved.programme } : null));
        },
      },
    );
  }

  function removeLevel(level: Level) {
    void pay.commitInstant(
      (p) => ({ ...p, levels: p.levels.filter((l) => l.id !== level.id) }),
      { key: `level-remove:${level.id}`, what: `${level.name} level` },
    ).then((ok) => {
      if (ok && openId === level.id) {
        setOpenId(null);
        if (groupDraft?.levelId === level.id) setGroupDraft(null);
      }
    });
  }

  function selectGroupForLevel(level: Level, nextGroupId: string) {
    if (nextGroupId === level.groupId) {
      if (groupDraft?.levelId === level.id) setGroupDraft(null);
      return;
    }
    setGroupDraft((prev) =>
      prev && prev.levelId === level.id
        ? { ...prev, groupId: nextGroupId, error: null }
        : {
            levelId: level.id,
            groupId: nextGroupId,
            effectiveFrom: nextFirst,
            reason: "",
            error: null,
            token: activeToken,
            baseProgramme: programme!,
          },
    );
  }

  async function saveGroupChange(level: Level) {
    if (!groupDraft || groupDraft.levelId !== level.id) return;
    if (!groupDraft.reason.trim()) {
      setGroupDraft({ ...groupDraft, error: "Add a reason before saving." });
      return;
    }
    setSavingGroup(true);
    try {
      const result = await pay.commitMoney(
        (p) => ({
          ...p,
          levels: p.levels.map((l) => (l.id === level.id ? { ...l, groupId: groupDraft.groupId } : l)),
        }),
        {
          key: `level-group:${level.id}`,
          what: `${level.name} commission group`,
          reason: groupDraft.reason,
          effectiveFrom: groupDraft.effectiveFrom,
          expectedToken: groupDraft.token,
          baseProgramme: groupDraft.baseProgramme,
        },
      );
      if (result.ok) {
        setGroupDraft(null);
      } else {
        setGroupDraft((prev) => (prev ? { ...prev, error: result.error } : null));
      }
    } finally {
      setSavingGroup(false);
    }
  }

  function startAdding() {
    const defaultGroup = nonSystemGroups[0]?.id ?? SYSTEM_GROUP_ID;
    const metals: Metal[] = ["bronze", "silver", "gold", "platinum"];
    const metal = metals[Math.min(programme!.levels.length, metals.length - 1)]!;
    setAdding({ name: "", metal, salary: DEFAULT_NEW_SALARY, groupId: defaultGroup, error: null });
  }

  async function saveNewLevel() {
    if (!adding || savingNew) return;
    const trimmed = adding.name.trim();
    if (!trimmed || trimmed.length > 40) {
      setAdding({ ...adding, error: "Enter a level name of 1–40 characters." });
      return;
    }
    const id = slugId(
      trimmed,
      programme!.levels.map((l) => l.id),
      ["order"],
    );
    const created: Level = {
      id,
      name: trimmed,
      metal: adding.metal,
      salary: adding.salary,
      groupId: adding.groupId,
    };
    let errorMsg: string | null = null;
    setSavingNew(true);
    try {
      const ok = await pay.commitInstant(
        (p) => ({ ...p, levels: [...p.levels, created] }),
        {
          key: `level-add:${id}`,
          what: `${trimmed} level`,
          onError: (msg) => {
            errorMsg = msg;
          },
        },
      );
      if (ok) {
        setAdding(null);
        setOpenId(id);
      } else if (errorMsg) {
        setAdding((prev) => (prev ? { ...prev, error: errorMsg } : null));
      }
    } finally {
      setSavingNew(false);
    }
  }

  async function handleReload() {
    await pay.reload();
    setGroupDraft(null);
    setNameEdits({});
    setNameError({});
  }

  const ruleReferencedLevels = new Set<string>();
  for (const rule of programme.rules) {
    if (rule.kind === "up") {
      ruleReferencedLevels.add(rule.fromLevelId);
      ruleReferencedLevels.add(rule.toLevelId);
    } else {
      ruleReferencedLevels.add(rule.levelId);
    }
  }

  return (
    <div className="grid max-w-4xl gap-4">
      <PayTabBar
        intro="A level is a step on the ladder. It suggests a salary and a commission group for the people on it; either can be set differently per person."
        saveProps={pay.status.props}
        stale={stale}
        onReload={handleReload}
      />

      {programme.levels.length === 0 && !adding ? (
        <p className="text-sm text-muted-foreground">No levels yet. Add a level to build your ladder.</p>
      ) : (
        <ul className={LIST} aria-label="Levels">
          {programme.levels.map((level, index) => {
            const people = activeCurrent.usage.levels[level.id] ?? 0;
            const inUseByRules = ruleReferencedLevels.has(level.id);
            const removeReason =
              people > 0
                ? `${peopleCount(people)} currently on this level. Move them to another level first.`
                : inUseByRules
                  ? "Used by a level-up or keep rule. Remove or update that rule first."
                  : null;
            const isOpen = openId === level.id;
            const activeGroupDraft = groupDraft?.levelId === level.id ? groupDraft : null;
            const shownGroupId = activeGroupDraft ? activeGroupDraft.groupId : level.groupId;
            const groupChanged = shownGroupId !== level.groupId;
            const groupOptions = groupChoicesFor(shownGroupId);
            const editedName = nameEdits[level.id] ?? level.name;

            return (
              <Row
                key={level.id}
                open={isOpen}
                onClick={() => void confirmDiscard().then((discard) => {
                  if (!discard) return;
                  if (openId) {
                    setNameEdits((prev) => {
                      if (!(openId in prev)) return prev;
                      const next = { ...prev };
                      delete next[openId];
                      return next;
                    });
                    setNameError((prev) => {
                      if (!(openId in prev)) return prev;
                      const next = { ...prev };
                      delete next[openId];
                      return next;
                    });
                  }
                  setGroupDraft(null);
                  setOpenId((prev) => (prev === level.id ? null : level.id));
                })}
                leading={<LevelMedal level={level} />}
                title={
                  <span className="inline-flex items-center gap-2">
                    <span>{level.name}</span>
                    <span className="text-xs font-normal text-muted-foreground">· Step {index + 1}</span>
                  </span>
                }
                subtitle={`Salary ${baht(level.salary)} · ${groupName(programme, level.groupId)} commission group`}
                meta={<span className="text-xs text-muted-foreground">{peopleCount(people)}</span>}
                detail={
                  <div className="grid gap-4 py-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="grid content-start gap-1.5">
                        <label htmlFor={`level-name-${level.id}`} className="text-xs font-medium text-muted-foreground">
                          Name
                        </label>
                        <Input
                          id={`level-name-${level.id}`}
                          value={editedName}
                          maxLength={40}
                          onChange={(event) => {
                            setNameEdits((prev) => ({ ...prev, [level.id]: event.target.value }));
                            setNameError((prev) => {
                              const next = { ...prev };
                              delete next[level.id];
                              return next;
                            });
                          }}
                          onBlur={() => commitName(level)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              commitName(level);
                            }
                          }}
                        />
                        {nameError[level.id] ? (
                          <p role="alert" className="text-xs text-destructive">{nameError[level.id]}</p>
                        ) : null}
                      </div>

                      <div className="grid content-start gap-1.5">
                        <span className="text-xs font-medium text-muted-foreground">Medal colour</span>
                        <ToggleGroup<Metal>
                          variant="segmented"
                          tone="subtle"
                          sizing="fit"
                          value={level.metal}
                          onValueChange={(metal) => updateLevelInstant(level.id, { metal }, `${level.name} medal`)}
                          aria-label={`${level.name} medal`}
                        >
                          {METAL_OPTIONS.map((opt) => (
                            <ToggleGroupItem key={opt.value} value={opt.value}>{opt.label}</ToggleGroupItem>
                          ))}
                        </ToggleGroup>
                      </div>

                      <div className="grid content-start gap-1.5">
                        <span className="text-xs font-medium text-muted-foreground">Suggested salary (monthly)</span>
                        <QuantityStepper
                          value={level.salary}
                          min={0}
                          max={MAX_SALARY_SATANG}
                          step={SALARY_STEP_SATANG}
                          formatValue={baht}
                          onChange={(salary) => updateLevelInstant(level.id, { salary }, `${level.name} salary`)}
                          decreaseLabel={`Lower ${level.name} salary`}
                          increaseLabel={`Raise ${level.name} salary`}
                          limitMessage="฿200,000 at most"
                        />
                      </div>

                      <div className="grid content-start gap-1.5">
                        <span className="text-xs font-medium text-muted-foreground">Default commission group</span>
                        {groupOptions.length <= 4 ? (
                          <ToggleGroup<string>
                            variant="segmented"
                            tone="subtle"
                            sizing="fit"
                            value={shownGroupId}
                            onValueChange={(nextGroupId) => selectGroupForLevel(level, nextGroupId)}
                            aria-label={`${level.name} commission group`}
                          >
                            {groupOptions.map((g) => (
                              <ToggleGroupItem key={g.id} value={g.id}>{g.name}</ToggleGroupItem>
                            ))}
                          </ToggleGroup>
                        ) : (
                          <SelectField
                            aria-label={`${level.name} commission group`}
                            value={shownGroupId}
                            onValueChange={(nextGroupId) => selectGroupForLevel(level, nextGroupId)}
                            options={groupOptions.map((g) => ({ value: g.id, label: g.name }))}
                          />
                        )}
                      </div>
                    </div>

                    {groupChanged && activeGroupDraft ? (
                      <div className="grid gap-3 border-t border-dashed border-border pt-3">
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <CalendarCheck aria-hidden className="size-4 text-muted-foreground" />
                          <span>Starts</span>
                          <DatePicker
                            size="sm"
                            aria-label="Commission group start date"
                            value={activeGroupDraft.effectiveFrom}
                            min={today}
                            max={addDays(today, 365)}
                            onValueChange={(effectiveFrom) =>
                              setGroupDraft((prev) => (prev ? { ...prev, effectiveFrom: effectiveFrom || nextFirst, error: null } : null))
                            }
                          />
                          <span className="text-muted-foreground">
                            · {activeGroupDraft.effectiveFrom >= nextFirst
                              ? `${monthOnlyLabel(today)} keeps the old group (${fullDate(activeGroupDraft.effectiveFrom)})`
                              : activeGroupDraft.effectiveFrom > today
                                ? `Applies from ${fullDate(activeGroupDraft.effectiveFrom)}`
                                : "Applies today"}
                          </span>
                        </div>
                        <ReasonField
                          compact
                          id={`level-group-reason-${level.id}`}
                          label="Reason"
                          value={activeGroupDraft.reason}
                          chips={GROUP_REASON_CHIPS}
                          maxLength={500}
                          error={activeGroupDraft.error}
                          onChange={(reason) => setGroupDraft((prev) => (prev ? { ...prev, reason, error: null } : null))}
                        />
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            disabled={!activeGroupDraft.reason.trim() || stale || savingGroup}
                            onClick={() => void saveGroupChange(level)}
                          >
                            {savingGroup ? "Saving…" : "Save commission group"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setGroupDraft(null)}
                          >
                            Discard
                          </Button>
                        </div>
                      </div>
                    ) : null}

                    <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={index === 0}
                        aria-label={`Move ${level.name} up`}
                        onClick={() => reorderLevel(level.id, level.name, -1)}
                      >
                        <ArrowUp aria-hidden className="size-4" />
                        Move up
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={index === programme.levels.length - 1}
                        aria-label={`Move ${level.name} down`}
                        onClick={() => reorderLevel(level.id, level.name, 1)}
                      >
                        <ArrowDown aria-hidden className="size-4" />
                        Move down
                      </Button>
                      <span className="ms-auto inline-flex items-center gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={removeReason !== null}
                          aria-label={`Remove ${level.name}`}
                          onClick={() => removeLevel(level)}
                        >
                          <Trash2 aria-hidden className="size-4" />
                          Remove
                        </Button>
                        {removeReason ? (
                          <InfoTip label={`Why ${level.name} can’t be removed`}>{removeReason}</InfoTip>
                        ) : null}
                      </span>
                    </div>
                  </div>
                }
              />
            );
          })}

          {adding ? (
            <li className="grid gap-3 px-3 py-3 sm:px-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="grid content-start gap-1.5">
                  <label htmlFor="new-level-name" className="text-xs font-medium text-muted-foreground">
                    New level name
                  </label>
                  <Input
                    id="new-level-name"
                    placeholder="e.g. Therapist"
                    maxLength={40}
                    value={adding.name}
                    onChange={(event) => setAdding({ ...adding, name: event.target.value, error: null })}
                  />
                </div>
                <div className="grid content-start gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">Medal colour</span>
                  <ToggleGroup<Metal>
                    variant="segmented"
                    tone="subtle"
                    sizing="fit"
                    value={adding.metal}
                    onValueChange={(metal) => setAdding({ ...adding, metal })}
                    aria-label="New level medal"
                  >
                    {METAL_OPTIONS.map((opt) => (
                      <ToggleGroupItem key={opt.value} value={opt.value}>{opt.label}</ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </div>
                <div className="grid content-start gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">Suggested salary (monthly)</span>
                  <QuantityStepper
                    value={adding.salary}
                    min={0}
                    max={MAX_SALARY_SATANG}
                    step={SALARY_STEP_SATANG}
                    formatValue={baht}
                    onChange={(salary) => setAdding({ ...adding, salary })}
                    decreaseLabel="Lower new level salary"
                    increaseLabel="Raise new level salary"
                    limitMessage="฿200,000 at most"
                  />
                </div>
                <div className="grid content-start gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">Default commission group</span>
                  {groupChoicesFor(adding.groupId).length <= 4 ? (
                    <ToggleGroup<string>
                      variant="segmented"
                      tone="subtle"
                      sizing="fit"
                      value={adding.groupId}
                      onValueChange={(groupId) => setAdding({ ...adding, groupId })}
                      aria-label="New level commission group"
                    >
                      {groupChoicesFor(adding.groupId).map((g) => (
                        <ToggleGroupItem key={g.id} value={g.id}>{g.name}</ToggleGroupItem>
                      ))}
                    </ToggleGroup>
                  ) : (
                    <SelectField
                      aria-label="New level commission group"
                      value={adding.groupId}
                      onValueChange={(groupId) => setAdding({ ...adding, groupId })}
                      options={groupChoicesFor(adding.groupId).map((g) => ({ value: g.id, label: g.name }))}
                    />
                  )}
                </div>
              </div>
              {adding.error ? <p role="alert" className="text-xs text-destructive">{adding.error}</p> : null}
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" disabled={!adding.name.trim() || savingNew} onClick={() => void saveNewLevel()}>
                  {savingNew ? "Saving…" : "Save level"}
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={savingNew} onClick={() => setAdding(null)}>
                  Cancel
                </Button>
              </div>
            </li>
          ) : null}
        </ul>
      )}

      <p className="text-xs text-muted-foreground">
        Changing a suggestion doesn’t change anyone’s salary. People who follow the level’s group move with it from the 1st.
      </p>

      {!adding ? (
        <div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="-ms-3"
            disabled={programme.levels.length >= 12}
            onClick={startAdding}
          >
            <Plus aria-hidden className="size-4" />
            Add a level
          </Button>
        </div>
      ) : null}

      <PayProgrammeFooter current={activeCurrent} programme={programme} onCancelScheduled={pay.cancelScheduled} />
    </div>
  );
}
