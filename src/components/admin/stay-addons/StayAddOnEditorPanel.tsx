import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import {
  STAY_ADD_ON_DESCRIPTION_MAX,
  STAY_ADD_ON_NAME_MAX,
  type StayAddOnChargeUnit,
  type StayAddOnLimit,
  type StayAddOnLimitKind,
  type StayAddOnPropertyScope,
} from "convex/shared/stayAddOns";
import { Archive, RotateCcw } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PhotoPickerButton } from "@/components/admin/PhotoPickerButton";
import { HistoryDisclosure } from "@/components/admin/RecordHistoryPanel";
import { usePhotoUpload } from "@/components/admin/usePhotoUpload";
import { Button } from "@/components/ui/button";
import { SaveStatus, useSaveStatus } from "@/components/ui/save-status";
import { staffDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { AddOnThumb, StayAddOnFieldsForm } from "./StayAddOnFieldsForm";
import { StayAddOnHistoryPanel } from "./StayAddOnHistoryPanel";
import {
  buildMaxByPropertyPayload,
  draftFromItem,
  eligiblePropertiesForLimit,
  focusHeadingIfCompactViewport,
  parsePositiveLimit,
  parsePriceToSatang,
  satangToInputText,
  syncDraftWithServerItem,
  type AddOnFormDraft,
  type CatalogueProperty,
  type CommitField,
  type DraftFieldKey,
  type FormFieldErrorKey,
  type FormFieldErrors,
  type StayAddOnUpdatePatch,
  type StayAddOnView,
  type VatProfile,
} from "./stayAddOnForm";

export function StayAddOnEditorPanel({
  item,
  properties,
  propertyNames,
  focusSignal = 0,
}: {
  item: StayAddOnView;
  properties: readonly CatalogueProperty[];
  propertyNames: ReadonlyMap<string, string>;
  focusSignal?: number;
}) {
  const updateStayAddOn = useMutation(api.bookings.stayAddOns.updateStayAddOn);
  const archiveStayAddOn = useMutation(api.bookings.stayAddOns.archiveStayAddOn);
  const restoreStayAddOn = useMutation(api.bookings.stayAddOns.restoreStayAddOn);
  const uploadAndSave = usePhotoUpload();
  const saveStatus = useSaveStatus();
  const fieldPrefix = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  const syncKey = `${item._id}:${item.revision}:${item.updatedAt}:${properties.map((p) => `${p._id}:${p.archived ? "1" : "0"}`).join(",")}`;
  const [prevItemId, setPrevItemId] = useState(item._id);
  const [prevSyncKey, setPrevSyncKey] = useState(syncKey);
  const [draft, setDraft] = useState<AddOnFormDraft>(() => draftFromItem(item, properties));
  const [dirtyFields, setDirtyFields] = useState<ReadonlySet<DraftFieldKey>>(() => new Set());
  const [validationError, setValidationError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FormFieldErrors>({});
  const [photoError, setPhotoError] = useState("");
  const [archiveConfirmOpen, setArchiveConfirmOpen] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);

  const draftRef = useRef(draft);
  const serverItemIdRef = useRef(item._id);
  const serverRevisionRef = useRef(item.revision);
  const latestRevisionRef = useRef(item.revision);
  const mutationQueueRef = useRef<Promise<void>>(Promise.resolve());

  function enqueueMutation<T>(fn: () => Promise<T>): Promise<T> {
    const run = mutationQueueRef.current.then(fn, fn);
    mutationQueueRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  useLayoutEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  useLayoutEffect(() => {
    if (serverItemIdRef.current !== item._id) {
      serverItemIdRef.current = item._id;
      serverRevisionRef.current = item.revision;
      latestRevisionRef.current = item.revision;
    } else if (serverRevisionRef.current !== item.revision) {
      serverRevisionRef.current = item.revision;
      latestRevisionRef.current = Math.max(latestRevisionRef.current, item.revision);
    }
  }, [item._id, item.revision]);

  // Only reset everything when switching to a different item._id.
  // For server updates to the same item, re-seed only non-dirty fields and keep validation errors & archive confirmation intact.
  if (prevItemId !== item._id) {
    setPrevItemId(item._id);
    setPrevSyncKey(syncKey);
    setDraft(draftFromItem(item, properties));
    setDirtyFields(new Set());
    setValidationError("");
    setFieldErrors({});
    setArchiveConfirmOpen(false);
  } else if (prevSyncKey !== syncKey) {
    setPrevSyncKey(syncKey);
    setDraft((curr) => syncDraftWithServerItem(curr, item, properties, dirtyFields));
  }

  useEffect(() => {
    if (focusSignal > 0) {
      focusHeadingIfCompactViewport(headingRef.current);
    }
  }, [focusSignal]);

  const existingLimitPropertyIds = useMemo(
    () =>
      item.limit.kind === "per_property"
        ? new Set(Object.keys(item.limit.byPropertyId))
        : undefined,
    [item.limit],
  );

  const isArchived = item.status === "archived";

  function markDirty(...keys: DraftFieldKey[]) {
    setDirtyFields((prev) => {
      if (keys.every((k) => prev.has(k))) return prev;
      const next = new Set(prev);
      for (const key of keys) next.add(key);
      return next;
    });
  }

  function clearDirty(...keys: DraftFieldKey[]) {
    setDirtyFields((prev) => {
      if (keys.every((k) => !prev.has(k))) return prev;
      const next = new Set(prev);
      for (const key of keys) next.delete(key);
      return next;
    });
  }

  function setFieldError(key: FormFieldErrorKey, message: string | undefined) {
    setFieldErrors((prev) => {
      if (prev[key] === message) return prev;
      const next = { ...prev };
      if (message) next[key] = message;
      else delete next[key];
      return next;
    });
  }

  function savePatch(
    key: string,
    what: string,
    patch: StayAddOnUpdatePatch,
    revertPatch: StayAddOnUpdatePatch,
    options?: {
      applyOptimistic?: () => void;
      onSaved?: () => void;
      onFailed?: () => void;
      revertDraft?: () => void;
    },
  ) {
    setValidationError("");
    let savedRevision = latestRevisionRef.current;

    void saveStatus.run(
      async () => {
        options?.applyOptimistic?.();
        try {
          await enqueueMutation(async () => {
            const result = await updateStayAddOn({
              stayAddOnId: item._id,
              expectedRevision: latestRevisionRef.current,
              ...patch,
            });
            savedRevision = result.revision;
            latestRevisionRef.current = Math.max(latestRevisionRef.current, result.revision);
          });
          options?.onSaved?.();
        } catch (err) {
          options?.onFailed?.();
          throw err;
        }
      },
      {
        key,
        what,
        undo: async () => {
          await enqueueMutation(async () => {
            const result = await updateStayAddOn({
              stayAddOnId: item._id,
              expectedRevision: savedRevision,
              ...revertPatch,
            });
            latestRevisionRef.current = Math.max(latestRevisionRef.current, result.revision);
          });
          options?.revertDraft?.();
        },
      },
    );
  }

  function commitName() {
    const trimmed = draft.name.trim();
    if (!trimmed || trimmed.length > STAY_ADD_ON_NAME_MAX) {
      setFieldError("name", `Enter a name of 1–${STAY_ADD_ON_NAME_MAX} characters.`);
      return;
    }
    setFieldError("name", undefined);
    if (trimmed === item.name) {
      clearDirty("name");
      return;
    }
    const previous = item.name;
    savePatch("name", "name", { name: trimmed }, { name: previous }, {
      onSaved: () => {
        if (draftRef.current.name.trim() === trimmed) clearDirty("name");
      },
      revertDraft: () => {
        clearDirty("name");
        setDraft((curr) => ({ ...curr, name: previous }));
      },
    });
  }

  function commitDescription() {
    const trimmed = draft.description.trim();
    if (trimmed.length > STAY_ADD_ON_DESCRIPTION_MAX) {
      setFieldError("description", `Description must be at most ${STAY_ADD_ON_DESCRIPTION_MAX} characters.`);
      return;
    }
    setFieldError("description", undefined);
    if (trimmed === item.description) {
      clearDirty("description");
      return;
    }
    const previous = item.description;
    savePatch("description", "description", { description: trimmed }, { description: previous }, {
      onSaved: () => {
        if (draftRef.current.description.trim() === trimmed) clearDirty("description");
      },
      revertDraft: () => {
        clearDirty("description");
        setDraft((curr) => ({ ...curr, description: previous }));
      },
    });
  }

  function commitPrice() {
    const parsed = parsePriceToSatang(draft.priceText);
    if (!parsed.ok) {
      setFieldError("price", parsed.error);
      return;
    }
    setFieldError("price", undefined);
    if (parsed.value === item.price) {
      clearDirty("priceText");
      return;
    }
    const previous = item.price;
    savePatch("price", "price", { price: parsed.value }, { price: previous }, {
      onSaved: () => {
        const currentParsed = parsePriceToSatang(draftRef.current.priceText);
        if (currentParsed.ok && currentParsed.value === parsed.value) clearDirty("priceText");
      },
      revertDraft: () => {
        clearDirty("priceText");
        setDraft((curr) => ({ ...curr, priceText: satangToInputText(previous) }));
      },
    });
  }

  function handleChargeUnitChange(nextUnit: StayAddOnChargeUnit) {
    if (nextUnit === item.chargeUnit && !dirtyFields.has("chargeUnit")) return;
    const previous = item.chargeUnit;
    savePatch("chargeUnit", "charge unit", { chargeUnit: nextUnit }, { chargeUnit: previous }, {
      applyOptimistic: () => setDraft((curr) => ({ ...curr, chargeUnit: nextUnit })),
      onSaved: () => clearDirty("chargeUnit"),
      onFailed: () => setDraft((curr) => ({ ...curr, chargeUnit: previous })),
      revertDraft: () => setDraft((curr) => ({ ...curr, chargeUnit: previous })),
    });
  }

  function handleVatChange(nextVat: VatProfile) {
    if (nextVat === item.vatProfile && !dirtyFields.has("vatProfile")) return;
    const previous = item.vatProfile;
    savePatch("vatProfile", "VAT", { vatProfile: nextVat }, { vatProfile: previous }, {
      applyOptimistic: () => setDraft((curr) => ({ ...curr, vatProfile: nextVat })),
      onSaved: () => clearDirty("vatProfile"),
      onFailed: () => setDraft((curr) => ({ ...curr, vatProfile: previous })),
      revertDraft: () => setDraft((curr) => ({ ...curr, vatProfile: previous })),
    });
  }

  function handleNoticeChange(nextHours: number) {
    if (nextHours === item.noticeHours && !dirtyFields.has("noticeHours")) return;
    const previous = item.noticeHours;
    savePatch("noticeHours", "notice window", { noticeHours: nextHours }, { noticeHours: previous }, {
      applyOptimistic: () => setDraft((curr) => ({ ...curr, noticeHours: nextHours })),
      onSaved: () => clearDirty("noticeHours"),
      onFailed: () => setDraft((curr) => ({ ...curr, noticeHours: previous })),
      revertDraft: () => setDraft((curr) => ({ ...curr, noticeHours: previous })),
    });
  }

  function handleLimitKindChange(nextKind: StayAddOnLimitKind) {
    const prevLimit = item.limit;
    setFieldError("maxPerStay", undefined);
    setFieldError("maxByProperty", undefined);

    if (nextKind === "none") {
      if (prevLimit.kind === "none") {
        clearDirty("limitKind", "maxPerStayText", "maxByPropertyText");
        setDraft((curr) => ({ ...curr, limitKind: "none" }));
        return;
      }
      savePatch("limit", "maximum", { limit: { kind: "none" } }, { limit: prevLimit }, {
        applyOptimistic: () => setDraft((curr) => ({ ...curr, limitKind: "none" })),
        onSaved: () => clearDirty("limitKind", "maxPerStayText", "maxByPropertyText"),
        onFailed: () => setDraft((curr) => ({ ...curr, limitKind: prevLimit.kind })),
        revertDraft: () => {
          clearDirty("limitKind", "maxPerStayText", "maxByPropertyText");
          setDraft((curr) => ({ ...curr, limitKind: prevLimit.kind }));
        },
      });
      return;
    }

    if (nextKind === "per_stay") {
      const parsed = parsePositiveLimit(draft.maxPerStayText || "1", "Maximum per stay");
      const limitValue = parsed.ok ? parsed.value : 1;
      const nextLimit: StayAddOnLimit = { kind: "per_stay", max: limitValue };
      savePatch("limit", "maximum", { limit: nextLimit }, { limit: prevLimit }, {
        applyOptimistic: () =>
          setDraft((curr) => ({ ...curr, limitKind: "per_stay", maxPerStayText: String(limitValue) })),
        onSaved: () => clearDirty("limitKind", "maxPerStayText", "maxByPropertyText"),
        onFailed: () => setDraft((curr) => ({ ...curr, limitKind: prevLimit.kind })),
        revertDraft: () => {
          clearDirty("limitKind", "maxPerStayText", "maxByPropertyText");
          setDraft((curr) => ({
            ...curr,
            limitKind: prevLimit.kind,
            maxPerStayText: prevLimit.kind === "per_stay" ? String(prevLimit.max) : curr.maxPerStayText,
          }));
        },
      });
      return;
    }

    // per_property: never auto-seed "1" into blank villa inputs.
    const eligible = eligiblePropertiesForLimit(
      properties,
      draft.propertyScope,
      draft.propertyIds,
      existingLimitPropertyIds,
    );
    setDraft((curr) => ({ ...curr, limitKind: "per_property" }));
    markDirty("limitKind");
    if (eligible.length === 0) {
      setFieldError("maxByProperty", "Select at least one villa below to set limits.");
      return;
    }
    const existingValid = buildMaxByPropertyPayload(draft.maxByPropertyText, eligible);
    if (existingValid.ok) {
      const nextLimit: StayAddOnLimit = { kind: "per_property", byPropertyId: existingValid.value };
      savePatch("limit", "maximum", { limit: nextLimit }, { limit: prevLimit }, {
        onSaved: () => clearDirty("limitKind", "maxByPropertyText"),
        revertDraft: () => {
          clearDirty("limitKind", "maxByPropertyText");
          setDraft((curr) => ({ ...curr, limitKind: prevLimit.kind }));
        },
      });
    }
  }

  function commitMaxPerStay() {
    if (draft.limitKind !== "per_stay") return;
    const parsed = parsePositiveLimit(draft.maxPerStayText, "Maximum per stay");
    if (!parsed.ok) {
      setFieldError("maxPerStay", parsed.error);
      return;
    }
    setFieldError("maxPerStay", undefined);
    if (item.limit.kind === "per_stay" && parsed.value === item.limit.max) {
      clearDirty("limitKind", "maxPerStayText");
      return;
    }
    const prevLimit = item.limit;
    savePatch(
      "limit",
      "maximum per stay",
      { limit: { kind: "per_stay", max: parsed.value } },
      { limit: prevLimit },
      {
        onSaved: () => {
          const currentParsed = parsePositiveLimit(draftRef.current.maxPerStayText, "Maximum per stay");
          if (currentParsed.ok && currentParsed.value === parsed.value) {
            clearDirty("limitKind", "maxPerStayText");
          }
        },
        revertDraft: () => {
          clearDirty("limitKind", "maxPerStayText");
          setDraft((curr) => ({
            ...curr,
            limitKind: prevLimit.kind,
            maxPerStayText: prevLimit.kind === "per_stay" ? String(prevLimit.max) : "1",
          }));
        },
      },
    );
  }

  function commitMaxByProperty() {
    if (draft.limitKind !== "per_property") return;
    const eligible = eligiblePropertiesForLimit(
      properties,
      draft.propertyScope,
      draft.propertyIds,
      existingLimitPropertyIds,
    );
    const parsed = buildMaxByPropertyPayload(draft.maxByPropertyText, eligible);
    if (!parsed.ok) {
      setFieldError("maxByProperty", parsed.error);
      return;
    }
    setFieldError("maxByProperty", undefined);

    const scopeChanged =
      draft.propertyScope !== item.propertyScope ||
      JSON.stringify(draft.propertyIds) !== JSON.stringify(item.propertyIds);
    const limitUnchanged =
      item.limit.kind === "per_property" &&
      JSON.stringify(parsed.value) === JSON.stringify(item.limit.byPropertyId);

    if (limitUnchanged && !scopeChanged) {
      clearDirty("limitKind", "maxByPropertyText", "propertyScope", "propertyIds");
      return;
    }

    const patch: StayAddOnUpdatePatch = {
      limit: { kind: "per_property", byPropertyId: parsed.value },
      ...(scopeChanged ? { propertyScope: draft.propertyScope, propertyIds: draft.propertyIds } : {}),
    };
    const revertPatch: StayAddOnUpdatePatch = {
      limit: item.limit,
      ...(scopeChanged ? { propertyScope: item.propertyScope, propertyIds: item.propertyIds } : {}),
    };

    savePatch("limit", "per-villa maximum", patch, revertPatch, {
      onSaved: () => clearDirty("limitKind", "maxByPropertyText", "propertyScope", "propertyIds"),
      revertDraft: () => {
        clearDirty("limitKind", "maxByPropertyText", "propertyScope", "propertyIds");
        setDraft((curr) => ({
          ...curr,
          limitKind: item.limit.kind,
          propertyScope: item.propertyScope,
          propertyIds: [...item.propertyIds],
        }));
      },
    });
  }

  function handlePropertyScopeChange(nextScope: StayAddOnPropertyScope) {
    setFieldError("propertyIds", undefined);
    setFieldError("maxByProperty", undefined);
    const prevScope = item.propertyScope;
    const prevIds = item.propertyIds;

    if (nextScope === "all") {
      if (prevScope === "all") {
        clearDirty("propertyScope", "propertyIds");
        setDraft((curr) => ({ ...curr, propertyScope: "all", propertyIds: [] }));
        return;
      }
      savePatch(
        "villas",
        "villas",
        { propertyScope: "all", propertyIds: [] },
        { propertyScope: prevScope, propertyIds: prevIds },
        {
          applyOptimistic: () => setDraft((curr) => ({ ...curr, propertyScope: "all", propertyIds: [] })),
          onSaved: () => clearDirty("propertyScope", "propertyIds"),
          onFailed: () => setDraft((curr) => ({ ...curr, propertyScope: prevScope, propertyIds: [...prevIds] })),
          revertDraft: () => {
            clearDirty("propertyScope", "propertyIds");
            setDraft((curr) => ({ ...curr, propertyScope: prevScope, propertyIds: [...prevIds] }));
          },
        },
      );
      return;
    }

    const activeVillas = properties.filter((p) => !p.archived);
    const defaultIds = draft.propertyIds.length > 0 ? draft.propertyIds : activeVillas.slice(0, 1).map((p) => p._id);
    if (defaultIds.length === 0) {
      setFieldError("propertyIds", "No active villas are available to select.");
      return;
    }

    if (draft.limitKind === "per_property" || item.limit.kind === "per_property") {
      // Keep only limits for the selected villas without auto-seeding "1".
      const eligible = eligiblePropertiesForLimit(properties, "selected", defaultIds, existingLimitPropertyIds);
      const parsed = buildMaxByPropertyPayload(draft.maxByPropertyText, eligible);
      if (!parsed.ok) {
        setDraft((curr) => ({ ...curr, propertyScope: "selected", propertyIds: defaultIds }));
        markDirty("propertyScope", "propertyIds", "limitKind", "maxByPropertyText");
        setFieldError("maxByProperty", parsed.error);
        return;
      }
      savePatch(
        "villas",
        "villas",
        {
          propertyScope: "selected",
          propertyIds: defaultIds,
          limit: { kind: "per_property", byPropertyId: parsed.value },
        },
        {
          propertyScope: prevScope,
          propertyIds: prevIds,
          limit: item.limit,
        },
        {
          applyOptimistic: () =>
            setDraft((curr) => ({ ...curr, propertyScope: "selected", propertyIds: defaultIds })),
          onSaved: () => clearDirty("propertyScope", "propertyIds", "limitKind", "maxByPropertyText"),
          onFailed: () => setDraft((curr) => ({ ...curr, propertyScope: prevScope, propertyIds: [...prevIds] })),
          revertDraft: () => {
            clearDirty("propertyScope", "propertyIds", "limitKind", "maxByPropertyText");
            setDraft((curr) => ({ ...curr, propertyScope: prevScope, propertyIds: [...prevIds] }));
          },
        },
      );
      return;
    }

    savePatch(
      "villas",
      "villas",
      { propertyScope: "selected", propertyIds: defaultIds },
      { propertyScope: prevScope, propertyIds: prevIds },
      {
        applyOptimistic: () =>
          setDraft((curr) => ({ ...curr, propertyScope: "selected", propertyIds: defaultIds })),
        onSaved: () => clearDirty("propertyScope", "propertyIds"),
        onFailed: () => setDraft((curr) => ({ ...curr, propertyScope: prevScope, propertyIds: [...prevIds] })),
        revertDraft: () => {
          clearDirty("propertyScope", "propertyIds");
          setDraft((curr) => ({ ...curr, propertyScope: prevScope, propertyIds: [...prevIds] }));
        },
      },
    );
  }

  function handlePropertyIdsChange(nextIds: Id<"properties">[]) {
    setFieldError("propertyIds", undefined);
    setFieldError("maxByProperty", undefined);
    if (nextIds.length === 0) {
      setDraft((curr) => ({ ...curr, propertyIds: [] }));
      markDirty("propertyIds");
      setFieldError("propertyIds", "Select at least one villa, or switch to All villas.");
      return;
    }

    const prevIds = item.propertyIds;
    if (draft.limitKind === "per_property" || item.limit.kind === "per_property") {
      // Never auto-seed "1" for a newly ticked villa; keep blank unless staff enter a number.
      const eligible = eligiblePropertiesForLimit(properties, "selected", nextIds, existingLimitPropertyIds);
      const parsed = buildMaxByPropertyPayload(draft.maxByPropertyText, eligible);
      if (!parsed.ok) {
        setDraft((curr) => ({ ...curr, propertyIds: nextIds }));
        markDirty("propertyIds", "limitKind", "maxByPropertyText");
        setFieldError("maxByProperty", parsed.error);
        return;
      }
      savePatch(
        "villas",
        "villas",
        {
          propertyScope: "selected",
          propertyIds: nextIds,
          limit: { kind: "per_property", byPropertyId: parsed.value },
        },
        {
          propertyScope: item.propertyScope,
          propertyIds: prevIds,
          limit: item.limit,
        },
        {
          applyOptimistic: () => setDraft((curr) => ({ ...curr, propertyIds: nextIds })),
          onSaved: () => clearDirty("propertyScope", "propertyIds", "limitKind", "maxByPropertyText"),
          onFailed: () => setDraft((curr) => ({ ...curr, propertyIds: [...prevIds] })),
          revertDraft: () => {
            clearDirty("propertyScope", "propertyIds", "limitKind", "maxByPropertyText");
            setDraft((curr) => ({ ...curr, propertyIds: [...prevIds] }));
          },
        },
      );
      return;
    }

    savePatch(
      "villas",
      "villas",
      { propertyScope: "selected", propertyIds: nextIds },
      { propertyScope: item.propertyScope, propertyIds: prevIds },
      {
        applyOptimistic: () => setDraft((curr) => ({ ...curr, propertyIds: nextIds })),
        onSaved: () => clearDirty("propertyScope", "propertyIds"),
        onFailed: () => setDraft((curr) => ({ ...curr, propertyIds: [...prevIds] })),
        revertDraft: () => {
          clearDirty("propertyScope", "propertyIds");
          setDraft((curr) => ({ ...curr, propertyIds: [...prevIds] }));
        },
      },
    );
  }

  function handleRequiresConfirmationChange(checked: boolean) {
    if (checked === item.requiresConfirmation && !dirtyFields.has("requiresConfirmation")) return;
    const previous = item.requiresConfirmation;
    savePatch(
      "requiresConfirmation",
      "staff confirmation",
      { requiresConfirmation: checked },
      { requiresConfirmation: previous },
      {
        applyOptimistic: () => setDraft((curr) => ({ ...curr, requiresConfirmation: checked })),
        onSaved: () => clearDirty("requiresConfirmation"),
        onFailed: () => setDraft((curr) => ({ ...curr, requiresConfirmation: previous })),
        revertDraft: () => setDraft((curr) => ({ ...curr, requiresConfirmation: previous })),
      },
    );
  }

  function handleQuestionPreferencesChange(nextPrefs: AddOnFormDraft["questionPreferences"]) {
    const prevPrefs = item.questionPreferences;
    const changedKey = Object.keys(nextPrefs).find((k) => nextPrefs[k] !== draft.questionPreferences[k]) ?? "all";
    savePatch(
      `question:${changedKey}`,
      "guest questions",
      { questionPreferences: nextPrefs },
      { questionPreferences: prevPrefs },
      {
        applyOptimistic: () => setDraft((curr) => ({ ...curr, questionPreferences: nextPrefs })),
        onSaved: () => clearDirty("questionPreferences"),
        onFailed: () => setDraft((curr) => ({ ...curr, questionPreferences: { ...prevPrefs } })),
        revertDraft: () => setDraft((curr) => ({ ...curr, questionPreferences: { ...prevPrefs } })),
      },
    );
  }

  function handleFieldsChange(patch: Partial<AddOnFormDraft>) {
    if ("name" in patch && patch.name !== undefined) {
      markDirty("name");
      setFieldError("name", undefined);
      setDraft((curr) => ({ ...curr, name: patch.name! }));
    }
    if ("description" in patch && patch.description !== undefined) {
      markDirty("description");
      setFieldError("description", undefined);
      setDraft((curr) => ({ ...curr, description: patch.description! }));
    }
    if ("priceText" in patch && patch.priceText !== undefined) {
      markDirty("priceText");
      setFieldError("price", undefined);
      setDraft((curr) => ({ ...curr, priceText: patch.priceText! }));
    }
    if ("maxPerStayText" in patch && patch.maxPerStayText !== undefined) {
      markDirty("limitKind", "maxPerStayText");
      setFieldError("maxPerStay", undefined);
      setDraft((curr) => ({ ...curr, maxPerStayText: patch.maxPerStayText! }));
    }
    if ("maxByPropertyText" in patch && patch.maxByPropertyText !== undefined) {
      markDirty("limitKind", "maxByPropertyText");
      setFieldError("maxByProperty", undefined);
      setDraft((curr) => ({ ...curr, maxByPropertyText: patch.maxByPropertyText! }));
    }
    if ("chargeUnit" in patch && patch.chargeUnit !== undefined) {
      handleChargeUnitChange(patch.chargeUnit);
    }
    if ("vatProfile" in patch && patch.vatProfile !== undefined) {
      handleVatChange(patch.vatProfile);
    }
    if ("noticeHours" in patch && patch.noticeHours !== undefined) {
      handleNoticeChange(patch.noticeHours);
    }
    if ("limitKind" in patch && patch.limitKind !== undefined) {
      handleLimitKindChange(patch.limitKind);
    }
    if ("propertyScope" in patch && patch.propertyScope !== undefined) {
      handlePropertyScopeChange(patch.propertyScope);
    }
    if ("propertyIds" in patch && patch.propertyIds !== undefined) {
      handlePropertyIdsChange(patch.propertyIds);
    }
    if ("requiresConfirmation" in patch && patch.requiresConfirmation !== undefined) {
      handleRequiresConfirmationChange(patch.requiresConfirmation);
    }
    if ("questionPreferences" in patch && patch.questionPreferences !== undefined) {
      handleQuestionPreferencesChange(patch.questionPreferences);
    }
  }

  function handleCommit(field: CommitField) {
    if (field === "name") commitName();
    else if (field === "description") commitDescription();
    else if (field === "price") commitPrice();
    else if (field === "maxPerStay") commitMaxPerStay();
    else if (field === "maxByProperty") commitMaxByProperty();
  }

  async function handleArchiveConfirm() {
    setArchiveBusy(true);
    setValidationError("");
    try {
      await enqueueMutation(async () => {
        const result = await archiveStayAddOn({
          stayAddOnId: item._id,
          expectedRevision: latestRevisionRef.current,
        });
        latestRevisionRef.current = Math.max(latestRevisionRef.current, result.revision);
      });
      setArchiveConfirmOpen(false);
    } catch (err) {
      setValidationError(errorText(err, "Could not archive this stay add-on."));
    } finally {
      setArchiveBusy(false);
    }
  }

  async function handleRestore() {
    setArchiveBusy(true);
    setValidationError("");
    try {
      await enqueueMutation(async () => {
        const result = await restoreStayAddOn({
          stayAddOnId: item._id,
          expectedRevision: latestRevisionRef.current,
        });
        latestRevisionRef.current = Math.max(latestRevisionRef.current, result.revision);
      });
    } catch (err) {
      setValidationError(errorText(err, "Could not restore this stay add-on."));
    } finally {
      setArchiveBusy(false);
    }
  }

  return (
    <section className="min-w-0 border-t border-border pt-4 lg:border-t-0 lg:border-s lg:ps-6 lg:pt-0">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
        <div className="min-w-0">
          <h3
            ref={headingRef}
            tabIndex={-1}
            className="rounded-xs text-base font-semibold text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {item.name}
          </h3>
          <p className="text-xs text-muted-foreground">
            {isArchived
              ? `Archived${item.archivedAt ? ` ${staffDate(item.archivedAt)}` : ""}. Restore to put back on sale.`
              : "Changes save as you go."}
          </p>
        </div>
        {!isArchived ? <SaveStatus {...saveStatus.props} /> : null}
      </div>

      <div className="min-w-0 pt-4">
        <StayAddOnFieldsForm
          draft={draft}
          properties={properties}
          existingLimitPropertyIds={existingLimitPropertyIds}
          isNew={false}
          disabled={isArchived}
          fieldPrefix={fieldPrefix}
          validationError={validationError}
          fieldErrors={fieldErrors}
          onChange={handleFieldsChange}
          onCommit={handleCommit}
          photoControl={
            <div className="grid gap-1">
              <PhotoPickerButton
                label
                shape="rounded-lg"
                photoUrl={item.imageUrl}
                name={item.name}
                unnamed="stay add-on"
                thumb={<AddOnThumb imageUrl={item.imageUrl} name={item.name} className="size-12" />}
                title={`${item.name} photo`}
                description="Shown to the desk in Checkout."
                disabled={isArchived}
                onPhoto={async (photo) => {
                  await saveStatus.run(
                    async () => {
                      await uploadAndSave(photo, async (storageId) => {
                        await enqueueMutation(async () => {
                          const result = await updateStayAddOn({
                            stayAddOnId: item._id,
                            expectedRevision: latestRevisionRef.current,
                            imageStorageId: storageId,
                          });
                          latestRevisionRef.current = Math.max(latestRevisionRef.current, result.revision);
                        });
                      });
                    },
                    { key: "photo", what: "photo" },
                  );
                }}
                onRemove={async () => {
                  await saveStatus.run(
                    async () => {
                      await enqueueMutation(async () => {
                        const result = await updateStayAddOn({
                          stayAddOnId: item._id,
                          expectedRevision: latestRevisionRef.current,
                          imageStorageId: null,
                        });
                        latestRevisionRef.current = Math.max(latestRevisionRef.current, result.revision);
                      });
                    },
                    { key: "photo", what: "photo" },
                  );
                }}
                onError={setPhotoError}
              />
              {photoError ? (
                <p role="alert" className="text-xs text-destructive">
                  {photoError}
                </p>
              ) : null}
            </div>
          }
        />

        <div className="mt-6 flex min-w-0 flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          {isArchived ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="min-h-11 sm:min-h-9"
              disabled={archiveBusy}
              onClick={() => void handleRestore()}
            >
              <RotateCcw aria-hidden className="size-4" />
              {archiveBusy ? "Restoring…" : "Restore"}
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-expanded={archiveConfirmOpen}
              aria-controls={`${fieldPrefix}-archive-confirm`}
              disabled={archiveBusy}
              className="min-h-11 text-destructive hover:bg-destructive/10 hover:text-destructive sm:min-h-9"
              onClick={() => setArchiveConfirmOpen((open) => !open)}
            >
              <Archive aria-hidden className="size-4" />
              Archive
            </Button>
          )}
        </div>

        {archiveConfirmOpen && !isArchived ? (
          <div
            id={`${fieldPrefix}-archive-confirm`}
            role="region"
            aria-label="Confirm archive"
            className="mt-3 grid gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3.5 text-sm"
          >
            <p className="text-foreground">
              <strong>Archive {item.name}?</strong> The desk can&apos;t sell it any more and Chat stops mentioning it. Any stays that already have it keep it.
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="min-h-11 sm:min-h-9"
                disabled={archiveBusy}
                onClick={() => setArchiveConfirmOpen(false)}
              >
                Keep it
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={archiveBusy}
                onClick={() => void handleArchiveConfirm()}
              >
                {archiveBusy ? "Archiving…" : "Archive"}
              </Button>
            </div>
          </div>
        ) : null}

        <div className="mt-5">
          <HistoryDisclosure label="History">
            <StayAddOnHistoryPanel
              stayAddOnId={item._id}
              title={`${item.name} history`}
              propertyNames={propertyNames}
            />
          </HistoryDisclosure>
        </div>
      </div>
    </section>
  );
}
