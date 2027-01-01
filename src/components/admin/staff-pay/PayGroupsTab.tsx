import { usePaginatedQuery, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { addDays } from "convex/shared/dates";
import { sameValue } from "convex/shared/referralProgram";
import { firstOfNextMonth } from "convex/shared/staffPay/plans";
import {
  SALE_TYPES,
  type Group,
  type Override,
  type PayProgramme,
  type SaleType,
} from "convex/shared/staffPay/programme";
import { resortTodayIso } from "convex/shared/time";
import { BedDouble, CalendarCheck, Flower2, Package, Plus, Repeat, ShoppingBag, Trash2, X } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { EntityPicker, type PickerOption } from "@/components/ui/entity-picker";
import { InfoTip } from "@/components/ui/info-tip";
import { Input } from "@/components/ui/input";
import { Row } from "@/components/ui/layout/row";
import { ReasonField } from "@/components/ui/reason-field";
import { SelectField } from "@/components/ui/select-field";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { PayProgrammeFooter, PayTabBar } from "./PayProgrammeFooter";
import { RateExamples } from "./RateExamples";
import { RateEditor } from "./RateEditor";
import {
  GROUP_REASON_CHIPS,
  LIST,
  NO_RATES,
  SALE_TYPE_META,
  defaultOverrideRate,
  fullDate,
  groupHasMoneyRules,
  groupRatesSummary,
  monthOnlyLabel,
  peopleCount,
  slugId,
} from "./staff-pay-copy";
import { usePayProgramme, type ProgrammeToken } from "./use-pay-programme";

const ICON_CLASS = "size-4 shrink-0 text-muted-foreground";
const SALE_TYPE_ICON: Record<SaleType, ReactNode> = {
  service: <Flower2 aria-hidden className={ICON_CLASS} />,
  product: <ShoppingBag aria-hidden className={ICON_CLASS} />,
  package: <Package aria-hidden className={ICON_CLASS} />,
  session: <Repeat aria-hidden className={ICON_CLASS} />,
  stayAddon: <BedDouble aria-hidden className={ICON_CLASS} />,
};

type GroupRatesDraft = {
  groupId: string;
  rates: Group["rates"];
  overrides: Override[];
  effectiveFrom: string;
  reason: string;
  error: string | null;
  token: ProgrammeToken;
  baseProgramme: PayProgramme;
};

type RemoveConfirm = {
  groupId: string;
  reason: string;
  error: string | null;
  token: ProgrammeToken;
  baseProgramme: PayProgramme;
};

/** Staff bookings › Pay › Commission groups: five sale types, item/category overrides, start date and reason. */
export function PayGroupsTab() {
  const pay = usePayProgramme();
  const today = resortTodayIso();
  const nextFirst = firstOfNextMonth(today);

  const [openId, setOpenId] = useState<string | null>(null);
  const [draft, setDraft] = useState<GroupRatesDraft | null>(null);
  const [nameEdits, setNameEdits] = useState<Record<string, string>>({});
  const [nameError, setNameError] = useState<Record<string, string>>({});
  const [addingOverrideFor, setAddingOverrideFor] = useState<string | null>(null);
  const [addingGroup, setAddingGroup] = useState<{ name: string; error: string | null } | null>(null);
  const [removeConfirm, setRemoveConfirm] = useState<RemoveConfirm | null>(null);
  const [savingRates, setSavingRates] = useState(false);
  const [savingNew, setSavingNew] = useState(false);
  const [removing, setRemoving] = useState(false);

  const programme = pay.programme;
  const openGroup = programme && draft ? programme.groups.find((g) => g.id === draft.groupId) : null;
  const ratesDirty = Boolean(
    openGroup &&
      draft &&
      (!sameValue(draft.rates, openGroup.rates) || !sameValue(draft.overrides, openGroup.overrides)),
  );
  const nameDirty = Boolean(
    programme &&
      Object.entries(nameEdits).some(([id, value]) => {
        const g = programme.groups.find((item) => item.id === id);
        return g !== undefined && value.trim() !== g.name;
      }),
  );
  const { confirmDiscard } = useUnsavedGuard(ratesDirty || Boolean(removeConfirm) || nameDirty);
  useUnsavedGuard(Boolean(addingGroup?.name.trim()));

  if (pay.loading) {
    return <Spinner label="Loading commission groups" />;
  }
  if (!pay.enabled || !pay.current || !programme || !pay.token) {
    return null;
  }

  const activeCurrent = pay.current;
  const activeToken = pay.token;
  const stale = pay.isDraftStale(draft?.token ?? removeConfirm?.token ?? null);

  function clearNameEdit(id: string | null) {
    if (!id) return;
    setNameEdits((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setNameError((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  async function openGroupRow(group: Group) {
    if (savingRates || removing || !(await confirmDiscard())) return;
    clearNameEdit(openId);
    if (openId === group.id) {
      setOpenId(null);
      setDraft(null);
      setAddingOverrideFor(null);
      setRemoveConfirm(null);
      return;
    }
    setOpenId(group.id);
    setAddingOverrideFor(null);
    setRemoveConfirm(null);
    if (group.system) {
      setDraft(null);
    } else {
      setDraft({
        groupId: group.id,
        rates: structuredClone(group.rates),
        overrides: structuredClone(group.overrides),
        effectiveFrom: nextFirst,
        reason: "",
        error: null,
        token: activeToken,
        baseProgramme: programme!,
      });
    }
  }

  function discardDraft(group: Group) {
    setDraft({
      groupId: group.id,
      rates: structuredClone(group.rates),
      overrides: structuredClone(group.overrides),
      effectiveFrom: nextFirst,
      reason: "",
      error: null,
      token: activeToken,
      baseProgramme: programme!,
    });
    setAddingOverrideFor(null);
  }

  function commitGroupName(group: Group) {
    const raw = nameEdits[group.id];
    if (raw === undefined) return;
    const trimmed = raw.trim();
    if (trimmed === group.name) {
      setNameEdits((prev) => {
        const next = { ...prev };
        delete next[group.id];
        return next;
      });
      setNameError((prev) => {
        const next = { ...prev };
        delete next[group.id];
        return next;
      });
      return;
    }
    if (!trimmed || trimmed.length > 40) {
      setNameError((prev) => ({ ...prev, [group.id]: "Enter a group name of 1–40 characters." }));
      return;
    }
    setNameError((prev) => {
      const next = { ...prev };
      delete next[group.id];
      return next;
    });
    void pay.commitInstant(
      (p) => ({
        ...p,
        groups: p.groups.map((g) => (g.id === group.id ? { ...g, name: trimmed } : g)),
      }),
      {
        key: `group-name:${group.id}`,
        what: `${group.name} name`,
        onError: (msg) => setNameError((prev) => ({ ...prev, [group.id]: msg })),
        onSaved: (saved) => {
          setDraft((prev) => (prev ? { ...prev, token: saved.token, baseProgramme: saved.programme } : null));
          setRemoveConfirm((prev) => (prev ? { ...prev, token: saved.token, baseProgramme: saved.programme } : null));
        },
      },
    );
    setNameEdits((prev) => {
      const next = { ...prev };
      delete next[group.id];
      return next;
    });
  }

  async function saveRates(group: Group) {
    if (!draft || draft.groupId !== group.id) return;
    if (!draft.reason.trim()) {
      setDraft({ ...draft, error: "Add a reason before saving." });
      return;
    }
    setSavingRates(true);
    try {
      const result = await pay.commitMoney(
        (p) => ({
          ...p,
          groups: p.groups.map((g) =>
            g.id === group.id ? { ...g, rates: draft.rates, overrides: draft.overrides } : g,
          ),
        }),
        {
          key: `group-rates:${group.id}`,
          what: `${group.name} rates`,
          reason: draft.reason,
          effectiveFrom: draft.effectiveFrom,
          expectedToken: draft.token,
          baseProgramme: draft.baseProgramme,
        },
      );
      if (result.ok) {
        setOpenId(null);
        setDraft(null);
        setAddingOverrideFor(null);
      } else {
        setDraft((prev) => (prev ? { ...prev, error: result.error } : null));
      }
    } finally {
      setSavingRates(false);
    }
  }

  async function saveNewGroup() {
    if (!addingGroup || savingNew) return;
    const trimmed = addingGroup.name.trim();
    if (!trimmed || trimmed.length > 40) {
      setAddingGroup({ ...addingGroup, error: "Enter a group name of 1–40 characters." });
      return;
    }
    const id = slugId(
      trimmed,
      programme!.groups.map((g) => g.id),
    );
    const created: Group = { id, name: trimmed, rates: structuredClone(NO_RATES), overrides: [] };
    let errorMsg: string | null = null;
    let savedState: { token: ProgrammeToken; programme: PayProgramme } | null = null;
    setSavingNew(true);
    try {
      const ok = await pay.commitInstant(
        (p) => ({ ...p, groups: [...p.groups, created] }),
        {
          key: `group-add:${id}`,
          what: `${trimmed} group`,
          onError: (msg) => {
            errorMsg = msg;
          },
          onSaved: (saved) => {
            savedState = saved;
          },
        },
      );
      if (ok && savedState) {
        const nextSaved = savedState as { token: ProgrammeToken; programme: PayProgramme };
        setAddingGroup(null);
        setOpenId(id);
        setDraft({
          groupId: id,
          rates: structuredClone(created.rates),
          overrides: [],
          effectiveFrom: nextFirst,
          reason: "",
          error: null,
          token: nextSaved.token,
          baseProgramme: nextSaved.programme,
        });
      } else if (errorMsg) {
        setAddingGroup((prev) => (prev ? { ...prev, error: errorMsg } : null));
      }
    } finally {
      setSavingNew(false);
    }
  }

  function handleRemoveGroupClick(group: Group) {
    if (!groupHasMoneyRules(group)) {
      void pay.commitInstant(
        (p) => ({ ...p, groups: p.groups.filter((g) => g.id !== group.id) }),
        { key: `group-remove:${group.id}`, what: `${group.name} group` },
      ).then((ok) => {
        if (ok && openId === group.id) {
          setOpenId(null);
          setDraft(null);
        }
      });
      return;
    }
    setRemoveConfirm({
      groupId: group.id,
      reason: "",
      error: null,
      token: activeToken,
      baseProgramme: programme!,
    });
  }

  async function confirmRemoveGroup(group: Group) {
    if (!removeConfirm || removeConfirm.groupId !== group.id || removing) return;
    if (!removeConfirm.reason.trim()) {
      setRemoveConfirm({ ...removeConfirm, error: "Add a reason before removing a group with rates." });
      return;
    }
    setRemoving(true);
    try {
      const result = await pay.commitMoney(
        (p) => ({ ...p, groups: p.groups.filter((g) => g.id !== group.id) }),
        {
          key: `group-remove:${group.id}`,
          what: `${group.name} group`,
          reason: removeConfirm.reason,
          expectedToken: removeConfirm.token,
          baseProgramme: removeConfirm.baseProgramme,
        },
      );
      if (result.ok) {
        setRemoveConfirm(null);
        setOpenId(null);
        setDraft(null);
      } else {
        setRemoveConfirm((prev) => (prev ? { ...prev, error: result.error } : null));
      }
    } finally {
      setRemoving(false);
    }
  }

  async function handleReload() {
    await pay.reload();
    setOpenId(null);
    setDraft(null);
    setRemoveConfirm(null);
    setNameEdits({});
    setNameError({});
  }

  return (
    <div className="grid max-w-4xl gap-4">
      <PayTabBar
        intro={
          <>
            Rates for each sale type. The most specific rate wins: an item, then its category, then the group.{" "}
            <InfoTip label="How commission is counted">
              On the price after discounts and coupons, excluding VAT, never more than the line. The rate is saved on each paid line.
            </InfoTip>
          </>
        }
        saveProps={pay.status.props}
        stale={stale}
        onReload={handleReload}
      />

      <ul className={LIST} aria-label="Commission groups">
        {programme.groups.map((group) => {
          const isOpen = openId === group.id;
          const people = activeCurrent.usage.groups[group.id] ?? 0;
          const usedByLevel = programme.levels.find((l) => l.groupId === group.id);
          const removeReason =
            people > 0
              ? `${peopleCount(people)} currently earn in this group. Move them to another group first.`
              : usedByLevel
                ? `Default group for ${usedByLevel.name}. Move that level to another group first.`
                : null;
          const activeDraft = draft?.groupId === group.id ? draft : null;
          const currentRates = activeDraft ? activeDraft.rates : group.rates;
          const currentOverrides = activeDraft ? activeDraft.overrides : group.overrides;
          const changed = Boolean(
            activeDraft &&
              (!sameValue(activeDraft.rates, group.rates) || !sameValue(activeDraft.overrides, group.overrides)),
          );
          const editedName = nameEdits[group.id] ?? group.name;
          const confirmingRemove = removeConfirm?.groupId === group.id ? removeConfirm : null;

          return (
            <Row
              key={group.id}
              open={isOpen}
              onClick={() => void openGroupRow(group)}
              title={
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span>{group.name}</span>
                  {group.system ? <StatusBadge plain tone="muted" label="New staff start here" /> : null}
                </span>
              }
              subtitle={groupRatesSummary(group)}
              meta={<span className="text-xs text-muted-foreground">{peopleCount(people)}</span>}
              detail={
                group.system ? (
                  <p className="py-3 text-sm text-muted-foreground">
                    Can’t be removed. Everyone who isn’t in another group earns nothing, and the month’s report flags them.
                  </p>
                ) : (
                  <div className="grid gap-4 py-3">
                    <div className="grid max-w-xs content-start gap-1.5">
                      <label htmlFor={`group-name-${group.id}`} className="text-xs font-medium text-muted-foreground">
                        Group name
                      </label>
                      <Input
                        id={`group-name-${group.id}`}
                        value={editedName}
                        maxLength={40}
                        onChange={(event) => {
                          setNameEdits((prev) => ({ ...prev, [group.id]: event.target.value }));
                          setNameError((prev) => {
                            const next = { ...prev };
                            delete next[group.id];
                            return next;
                          });
                        }}
                        onBlur={() => commitGroupName(group)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            commitGroupName(group);
                          }
                        }}
                      />
                      {nameError[group.id] ? (
                        <p role="alert" className="text-xs text-destructive">{nameError[group.id]}</p>
                      ) : null}
                    </div>

                    <ul className="grid gap-3">
                      {SALE_TYPES.map((saleType) => (
                        <li key={saleType} className="grid gap-1.5 sm:grid-cols-[220px_minmax(0,1fr)] sm:items-center">
                          <span className="flex items-center gap-2 text-sm font-medium">
                            {SALE_TYPE_ICON[saleType]}
                            <span>{SALE_TYPE_META[saleType].label}</span>
                            <InfoTip label={SALE_TYPE_META[saleType].label}>{SALE_TYPE_META[saleType].hint}</InfoTip>
                          </span>
                          <RateEditor
                            rate={currentRates[saleType]}
                            label={SALE_TYPE_META[saleType].label}
                            onChange={(nextRate) =>
                              setDraft((prev) =>
                                prev && prev.groupId === group.id
                                  ? { ...prev, rates: { ...prev.rates, [saleType]: nextRate }, error: null }
                                  : prev,
                              )
                            }
                          />
                        </li>
                      ))}
                    </ul>

                    <RateExamples programme={programme} group={activeDraft ? { ...group, rates: activeDraft.rates, overrides: activeDraft.overrides } : group} unsaved={changed} />

                    <div className="grid gap-2">
                      <span className="text-xs font-medium text-muted-foreground">Overrides</span>
                      {currentOverrides.length > 0 ? (
                        <ul className={LIST}>
                          {currentOverrides.map((override, index) => (
                            <li
                              key={`${override.saleType}|${override.scope}|${override.refId}`}
                              className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm sm:px-4"
                            >
                              <span className="min-w-0 flex-1">
                                <span className="font-medium">{override.label}</span>{" "}
                                <span className="text-xs text-muted-foreground">· {SALE_TYPE_META[override.saleType].short} · {override.scope === "item" ? "Item" : "Category"}</span>
                              </span>
                              {/* A phone: the name with its ×, then the rate in one line under it. */}
                              <div className="max-sm:order-1 max-sm:basis-full">
                                <RateEditor
                                  rate={override.rate}
                                  label={override.label}
                                  onChange={(rate) =>
                                    setDraft((prev) =>
                                      prev && prev.groupId === group.id
                                        ? {
                                            ...prev,
                                            overrides: prev.overrides.map((item, i) => (i === index ? { ...item, rate } : item)),
                                            error: null,
                                          }
                                        : prev,
                                    )
                                  }
                                />
                              </div>
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                className="size-8"
                                aria-label={`Remove ${override.label}`}
                                onClick={() =>
                                  setDraft((prev) =>
                                    prev && prev.groupId === group.id
                                      ? { ...prev, overrides: prev.overrides.filter((_, i) => i !== index), error: null }
                                      : prev,
                                  )
                                }
                              >
                                <X className="size-4" />
                              </Button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-sm text-muted-foreground">None. Every item uses the group’s rates.</p>
                      )}

                      {addingOverrideFor === group.id ? (
                        <OverrideAdder
                          group={group}
                          existing={currentOverrides}
                          onAdd={(override) => {
                            setDraft((prev) =>
                              prev && prev.groupId === group.id
                                ? { ...prev, overrides: [...prev.overrides, override], error: null }
                                : prev,
                            );
                            setAddingOverrideFor(null);
                          }}
                          onCancel={() => setAddingOverrideFor(null)}
                        />
                      ) : (
                        <div>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="-ms-3"
                            disabled={currentOverrides.length >= 50}
                            onClick={() => setAddingOverrideFor(group.id)}
                          >
                            <Plus aria-hidden className="size-4" />
                            Add override
                          </Button>
                        </div>
                      )}
                    </div>

                    {changed && activeDraft ? (
                      <div className="grid gap-3 border-t border-dashed border-border pt-3">
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          <CalendarCheck aria-hidden className="size-4 text-muted-foreground" />
                          <span>Starts</span>
                          <DatePicker
                            size="sm"
                            aria-label="Rates start date"
                            value={activeDraft.effectiveFrom}
                            min={today}
                            max={addDays(today, 365)}
                            onValueChange={(effectiveFrom) =>
                              setDraft((prev) => (prev ? { ...prev, effectiveFrom: effectiveFrom || nextFirst, error: null } : null))
                            }
                          />
                          <span className="text-muted-foreground">
                            · {activeDraft.effectiveFrom >= nextFirst
                              ? `${monthOnlyLabel(today)} keeps the old rates (${fullDate(activeDraft.effectiveFrom)})`
                              : activeDraft.effectiveFrom > today
                                ? `Applies from ${fullDate(activeDraft.effectiveFrom)}`
                                : "Applies to paid lines from today"}
                          </span>
                        </div>
                        <ReasonField
                          compact
                          id={`reason-${group.id}`}
                          label="Reason"
                          value={activeDraft.reason}
                          chips={GROUP_REASON_CHIPS}
                          maxLength={500}
                          error={activeDraft.error}
                          onChange={(reason) => setDraft((prev) => (prev ? { ...prev, reason, error: null } : null))}
                        />
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            disabled={!activeDraft.reason.trim() || stale || savingRates}
                            onClick={() => void saveRates(group)}
                          >
                            {savingRates ? "Saving…" : "Save rates"}
                          </Button>
                          <Button type="button" size="sm" variant="ghost" onClick={() => discardDraft(group)}>
                            Discard
                          </Button>
                        </div>
                      </div>
                    ) : null}

                    {confirmingRemove ? (
                      <div className="grid gap-3 border-t border-dashed border-border pt-3">
                        <p className="text-xs text-muted-foreground">
                          Removing a group with rates applies today and is recorded in History.
                        </p>
                        <ReasonField
                          compact
                          id={`remove-reason-${group.id}`}
                          label="Reason"
                          value={confirmingRemove.reason}
                          chips={GROUP_REASON_CHIPS}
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
                            onClick={() => void confirmRemoveGroup(group)}
                          >
                            {removing ? "Removing…" : "Confirm removal"}
                          </Button>
                          <Button type="button" size="sm" variant="ghost" disabled={removing} onClick={() => setRemoveConfirm(null)}>
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center justify-end gap-1 border-t border-border pt-3">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={removeReason !== null || ratesDirty}
                          aria-label={`Remove group ${group.name}`}
                          onClick={() => handleRemoveGroupClick(group)}
                        >
                          <Trash2 aria-hidden className="size-4" />
                          Remove group
                        </Button>
                        {removeReason ? (
                          <InfoTip label={`Why ${group.name} can’t be removed`}>{removeReason}</InfoTip>
                        ) : null}
                      </div>
                    )}
                  </div>
                )
              }
            />
          );
        })}

        {addingGroup ? (
          <li className="grid gap-3 px-3 py-3 sm:px-4">
            <div className="grid max-w-xs content-start gap-1.5">
              <label htmlFor="new-group-name" className="text-xs font-medium text-muted-foreground">
                New commission group name
              </label>
              <Input
                id="new-group-name"
                placeholder="e.g. Senior"
                maxLength={40}
                value={addingGroup.name}
                onChange={(event) => setAddingGroup({ name: event.target.value, error: null })}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void saveNewGroup();
                  }
                }}
              />
            </div>
            {addingGroup.error ? <p role="alert" className="text-xs text-destructive">{addingGroup.error}</p> : null}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                disabled={!addingGroup.name.trim() || ratesDirty || Boolean(removeConfirm) || savingNew}
                onClick={() => void saveNewGroup()}
              >
                {savingNew ? "Saving…" : "Save group"}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={savingNew} onClick={() => setAddingGroup(null)}>
                Cancel
              </Button>
            </div>
          </li>
        ) : null}
      </ul>

      {!addingGroup ? (
        <div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="-ms-3"
            disabled={programme.groups.length >= 20 || ratesDirty || Boolean(removeConfirm)}
            onClick={() => setAddingGroup({ name: "", error: null })}
          >
            <Plus aria-hidden className="size-4" />
            Add a group
          </Button>
        </div>
      ) : null}

      <PayProgrammeFooter current={activeCurrent} programme={programme} onCancelScheduled={pay.cancelScheduled} />
    </div>
  );
}

const HAS_CATEGORIES: ReadonlySet<SaleType> = new Set(["service", "session", "product"]);

function OverrideAdder({
  group,
  existing,
  onAdd,
  onCancel,
}: {
  group: Group;
  existing: readonly Override[];
  onAdd: (override: Override) => void;
  onCancel: () => void;
}) {
  const [saleType, setSaleType] = useState<SaleType>("service");
  const [scope, setScope] = useState<"item" | "category">("item");

  const services = useQuery(
    api.services.admin.listServices,
    saleType === "service" || saleType === "session" ? { includeArchived: false } : "skip",
  );
  const productCategories = useQuery(
    api.services.pay.programme.productCategoryOptions,
    saleType === "product" ? {} : "skip",
  );
  const productPage = usePaginatedQuery(
    api.services.pay.programme.productOptions,
    saleType === "product" ? {} : "skip",
    { initialNumItems: 50 },
  );
  const packagePage = usePaginatedQuery(
    api.services.pay.programme.packageOptions,
    saleType === "package" ? {} : "skip",
    { initialNumItems: 50 },
  );
  const membershipPlans = useQuery(
    api.pos.memberships.listPlans,
    saleType === "package" ? {} : "skip",
  );
  const stayAddOns = useQuery(
    api.bookings.stayAddOns.listStayAddOns,
    saleType === "stayAddon" ? { includeArchived: false } : "skip",
  );

  const effectiveScope: "item" | "category" = HAS_CATEGORIES.has(saleType) ? scope : "item";
  const page = saleType === "package" ? packagePage : saleType === "product" && effectiveScope === "item" ? productPage : null;
  const loadingOptions =
    (saleType === "service" || saleType === "session") ? services === undefined
      : saleType === "product"
        ? (effectiveScope === "item" ? productPage.status === "LoadingFirstPage" : productCategories === undefined)
        : saleType === "package"
          ? (packagePage.status === "LoadingFirstPage" || membershipPlans === undefined)
          : stayAddOns === undefined;
  const taken = useMemo(
    () => new Set(existing.map((o) => `${o.saleType}|${o.scope}|${o.refId}`)),
    [existing],
  );

  const options = useMemo<PickerOption<string>[]>(() => {
    const raw: PickerOption<string>[] = [];
    if (saleType === "service" || saleType === "session") {
      if (effectiveScope === "item") {
        for (const s of services ?? []) {
          raw.push({ value: s._id, label: s.name, group: s.category });
        }
      } else {
        const categories = [...new Set((services ?? []).map((s) => s.category).filter(Boolean))].sort();
        for (const cat of categories) {
          raw.push({ value: cat, label: cat });
        }
      }
    } else if (saleType === "product") {
      if (effectiveScope === "item") {
        for (const p of productPage.results) {
          raw.push({ value: p._id, label: p.name, group: p.categoryName });
        }
      } else {
        for (const c of productCategories ?? []) {
          raw.push({ value: c._id, label: c.name });
        }
      }
    } else if (saleType === "package") {
      for (const item of packagePage.results) {
        raw.push({ value: item._id, label: item.name, group: "Packages" });
      }
      raw.push({ value: "credit", label: "Credit top-up", group: "Store credit" });
      for (const plan of membershipPlans?.plans ?? []) {
        if (!plan.archived) {
          raw.push({ value: plan._id, label: plan.name, group: "Membership plans" });
        }
      }
    } else if (saleType === "stayAddon") {
      for (const item of stayAddOns?.items ?? []) {
        raw.push({ value: item._id, label: item.name });
      }
    }
    return raw.filter((opt) => !taken.has(`${saleType}|${effectiveScope}|${opt.value}`));
  }, [effectiveScope, membershipPlans, packagePage.results, productCategories, productPage.results, saleType, services, stayAddOns, taken]);

  const emptyLabel = loadingOptions
    ? "Loading…"
    : page?.status === "CanLoadMore"
      ? "All loaded items are already overridden. Load more below."
      : "Nothing else available to override.";

  return (
    <div className="grid gap-2 border-t border-dashed border-border pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-48">
          <SelectField
            aria-label="Override sale type"
            value={saleType}
            onValueChange={(next) => {
              const typed = next as SaleType;
              setSaleType(typed);
              if (!HAS_CATEGORIES.has(typed)) setScope("item");
            }}
            options={SALE_TYPES.map((type) => ({ value: type, label: SALE_TYPE_META[type].label }))}
          />
        </div>
        {HAS_CATEGORIES.has(saleType) ? (
          <ToggleGroup<"item" | "category">
            variant="segmented"
            tone="subtle"
            sizing="fit"
            value={effectiveScope}
            onValueChange={setScope}
            aria-label="Override scope"
          >
            <ToggleGroupItem value="item">Item</ToggleGroupItem>
            <ToggleGroupItem value="category">Category</ToggleGroupItem>
          </ToggleGroup>
        ) : null}
        <Button type="button" size="sm" variant="ghost" className="ms-auto" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <EntityPicker
        compact
        label="Override target"
        options={options}
        value={undefined}
        onChange={(refId) => {
          const picked = options.find((opt) => opt.value === refId);
          if (!picked) return;
          onAdd({
            saleType,
            scope: effectiveScope,
            refId,
            label: picked.label.trim().slice(0, 80).trim(),
            rate: defaultOverrideRate(group, saleType),
          });
        }}
        placeholder={`Choose ${effectiveScope === "category" ? "a category" : "an item"}…`}
        searchLabel={`Search ${SALE_TYPE_META[saleType].short.toLowerCase()}`}
        emptyLabel={emptyLabel}
        noResultsLabel={page?.status === "CanLoadMore" ? "No match in loaded items. Load more below." : "No match."}
      />
      {page?.status === "CanLoadMore" || page?.status === "LoadingMore" ? (
        <Button type="button" size="sm" variant="ghost" disabled={page.isLoading} onClick={() => page.loadMore(50)}>
          {page.isLoading ? "Loading…" : saleType === "package" ? "Load more packages" : "Load more products"}
        </Button>
      ) : null}
    </div>
  );
}
