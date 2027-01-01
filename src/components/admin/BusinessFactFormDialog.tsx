import { api } from "convex/_generated/api";
import { useMutation } from "convex/react";
import { useEffect, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import {
  BUSINESS_FACT_STATUSES,
  EMPTY_FACT_FORM,
  FACT_LIMITS,
  type AdminBusinessFact,
  type AdminFactProperty,
  type BusinessFactStatus,
  type FactFormValues,
  factFormValues,
  factSavePayload,
  validateFactForm,
} from "@/components/admin/business-facts-form";
import { STATUS_LABELS } from "@/components/admin/labels";
import type { Id } from "convex/_generated/dataModel";
import { errorText } from "@/shared/format/errors";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";

/**
 * What the fact dialog edits: an existing fact, a new fact prefilled from a missing-information
 * report (resolves that report when approved), or (empty) a blank new fact.
 */
export type FactFormTarget = {
  fact?: AdminBusinessFact;
  /** Prefill from a guest question and resolve its report once the fact is approved. */
  fromUnknown?: {
    unknownQuestionId: Id<"chatUnknownQuestions">;
    question: string;
    propertyId?: Id<"properties">;
  };
  /** Prefill a blank draft fact from arbitrary text (e.g. a chat message), resolving nothing. */
  fromMessage?: { question: string; propertyId?: Id<"properties">; propertySlug?: string };
};

const STATUS_LABEL: Record<BusinessFactStatus, string> = STATUS_LABELS.businessFact;

function initialValues(target: FactFormTarget): FactFormValues {
  if (target.fact) return factFormValues(target.fact);
  if (target.fromUnknown) {
    // Only an approved fact resolves the report, so a fact from a question starts approved.
    return {
      ...EMPTY_FACT_FORM,
      title: target.fromUnknown.question.slice(0, FACT_LIMITS.title),
      body: "",
      propertyId: target.fromUnknown.propertyId ?? "",
      status: "approved",
    };
  }
  if (target.fromMessage) {
    return {
      ...EMPTY_FACT_FORM,
      title: target.fromMessage.question.slice(0, FACT_LIMITS.title),
      propertyId: target.fromMessage.propertyId ?? "",
    };
  }
  return EMPTY_FACT_FORM;
}

export function BusinessFactFormDialog({
  target,
  properties,
  onClose,
  onSaved,
}: {
  target: FactFormTarget | null;
  properties: readonly AdminFactProperty[];
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [typed, setTyped] = useState(false);
  const { confirmDiscard } = useUnsavedGuard(typed && target !== null);
  const close = async () => {
    if (!(await confirmDiscard())) return;
    flushSync(() => setTyped(false));
    onClose();
  };
  return (
    <Dialog open={target !== null} onOpenChange={(isOpen) => { if (!isOpen) void close(); }}>
      {/* Beside the page from iPad up, so the conversation it comes from stays readable. */}
      <DialogContent panel className="max-h-[90dvh] max-w-2xl overflow-y-auto md:w-[32rem]">
        {/* Mounted per open, so the form state starts fresh each time. */}
        {target ? (
          <FactForm target={target} properties={properties} onTyped={setTyped} onCancel={() => void close()} onClose={onClose} onSaved={onSaved} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function FactForm({
  target,
  properties,
  onTyped,
  onCancel,
  onClose,
  onSaved,
}: {
  target: FactFormTarget;
  properties: readonly AdminFactProperty[];
  onTyped: (typed: boolean) => void;
  onCancel: () => void;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const [opened] = useState(() => initialValues(target));
  const [form, setForm] = useState<FactFormValues>(opened);
  // A fact started from a chat applies to that chat's villa until staff choose otherwise. The
  // property list loads after the form opens, so the slug is matched once it arrives.
  const [scopedFromChat, setScopedFromChat] = useState(false);
  const [scopeChosen, setScopeChosen] = useState(false);
  const chatSlug = target.fromMessage?.propertySlug;
  const chatProperty = properties.find((property) => property.slug === chatSlug);
  const needsScopeChoice = !!chatSlug && chatProperty?.status !== "active" && !scopeChosen;
  if (!scopedFromChat && chatSlug && chatProperty?.status === "active") {
    setScopedFromChat(true);
    setForm((current) => (current.propertyId ? current : { ...current, propertyId: chatProperty._id }));
  }
  // The villa a chat filled in by itself is not typing.
  const typed = (Object.keys(form) as (keyof FactFormValues)[]).some((key) => (key !== "propertyId" || scopeChosen) && form[key] !== opened[key]);
  useEffect(() => {
    onTyped(typed);
    return () => onTyped(false);
  }, [typed, onTyped]);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const save = useMutation(api.concierge.businessFacts.adminSave);

  const editing = target.fact ?? null;
  const fromUnknown = target.fromUnknown ?? null;
  const guestQuestion = fromUnknown?.question ?? target.fromMessage?.question;
  const activeProperties = properties.filter((property) => property.status === "active");
  // Keep an archived/inactive scope visible when editing a fact that already uses it.
  const scopeOptions =
    editing?.propertyId && !activeProperties.some((property) => property._id === editing.propertyId)
      ? [...activeProperties, ...properties.filter((property) => property._id === editing.propertyId)]
      : activeProperties;

  function update<K extends keyof FactFormValues>(key: K, value: FactFormValues[K]) {
    if (key === "propertyId") {
      setScopedFromChat(true);
      setScopeChosen(true);
    }
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    if (needsScopeChoice) {
      setFormError("Choose an active villa or All properties for this fact.");
      return;
    }
    const invalid = validateFactForm(form);
    if (invalid) {
      setFormError(invalid.message);
      return;
    }
    if (fromUnknown && form.status !== "approved") {
      setFormError("Approve the fact to resolve the missing-information report.");
      return;
    }
    setSaving(true);
    try {
      const payload = factSavePayload(form);
      await save({
        ...(editing ? { factId: editing._id, expectedRevision: editing.revision } : {}),
        ...(fromUnknown ? { unknownQuestionId: fromUnknown.unknownQuestionId } : {}),
        title: payload.title,
        body: payload.body,
        searchText: payload.searchText,
        source: payload.source,
        propertyId: payload.propertyId,
        status: payload.status,
      });
      flushSync(() => onTyped(false));
      onSaved?.();
      onClose();
    } catch (error) {
      setFormError(errorText(error, "Unable to save the fact."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {editing ? "Edit business fact" : fromUnknown ? "Create a fact from this question" : "Add a business fact"}
        </DialogTitle>
        <DialogDescription>
          The concierge quotes approved facts to guests. Write each fact once, with where you checked it and the
          villas it covers.
        </DialogDescription>
      </DialogHeader>
      <form className="@container grid gap-4" onSubmit={submit}>
        <div className={fromUnknown ? "grid gap-4" : "grid gap-4 @lg:grid-cols-[minmax(0,1fr)_12rem]"}>
          <div className="grid gap-2">
            <Label htmlFor="fact-title">Title</Label>
            <Input
              id="fact-title"
              value={form.title}
              maxLength={FACT_LIMITS.title}
              onChange={(event) => update("title", event.target.value)}
              placeholder="Breakfast policy"
            />
          </div>
          {/* A fact from a question is saved approved, which resolves the report; no status to pick. */}
          {fromUnknown ? null : (
            <div className="grid gap-2">
              <Label htmlFor="fact-status">Visibility</Label>
              <Select value={form.status} onValueChange={(value) => update("status", value as BusinessFactStatus)}>
                <SelectTrigger id="fact-status" className="h-10 rounded-lg">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {BUSINESS_FACT_STATUSES.map((status) => (
                    <SelectItem key={status} value={status}>
                      {status === "draft" ? "Staff draft" : status === "approved" ? "Guest-facing" : STATUS_LABEL[status]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>

        <div className="grid gap-2">
          {/* The guest's full question stays readable beside the answer; the title is an editable copy. */}
          {guestQuestion ? (
            <figure className="grid gap-1 rounded-lg border border-border bg-muted/40 px-3 py-2">
              <figcaption id="fact-guest-question-label" className="text-xs font-medium text-muted-foreground">Guest asked</figcaption>
              <blockquote aria-labelledby="fact-guest-question-label" className="whitespace-pre-wrap break-words text-sm text-foreground" data-sentence-budget="ignore">
                {guestQuestion}
              </blockquote>
            </figure>
          ) : null}
          <Label htmlFor="fact-body">Fact</Label>
          <Textarea
            id="fact-body"
            value={form.body}
            maxLength={FACT_LIMITS.body}
            onChange={(event) => update("body", event.target.value)}
            className="min-h-32"
            placeholder="Breakfast is included for all villa stays, served 7–10am at the main house."
          />
        </div>

        <div className="grid gap-2">
          <Label htmlFor="fact-search-text">Words guests might use</Label>
          <Textarea
            id="fact-search-text"
            value={form.searchText}
            maxLength={FACT_LIMITS.searchText}
            onChange={(event) => update("searchText", event.target.value)}
            className="min-h-20"
            placeholder="breakfast, morning meal, buffet"
            aria-describedby="fact-search-text-hint"
          />
          <p id="fact-search-text-hint" className="text-xs text-muted-foreground">
            In English. Questions in Thai or Korean are matched through these words too.
          </p>
        </div>

        <div className="grid gap-4 @lg:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="fact-scope">Applies to</Label>
            <Select value={form.propertyId || (needsScopeChoice ? "" : "all")} onValueChange={(value) => update("propertyId", value === "all" ? "" : value)}>
              <SelectTrigger id="fact-scope" className="h-10 rounded-lg">
                <SelectValue placeholder="Choose villas" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All properties</SelectItem>
                {scopeOptions.map((property) => (
                  <SelectItem key={property._id} value={property._id}>
                    {property.name}
                    {property.status !== "active" ? " (inactive)" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {needsScopeChoice ? (
              <p className="text-xs text-muted-foreground">{chatProperty ? "This chat’s villa is inactive." : "This chat’s villa has not been resolved."} Choose an active villa or All properties before saving.</p>
            ) : null}
          </div>
          <div className="grid gap-2">
            <Label htmlFor="fact-source">Source</Label>
            <Input
              id="fact-source"
              value={form.source}
              maxLength={FACT_LIMITS.source}
              onChange={(event) => update("source", event.target.value)}
              placeholder="Where you verified this (e.g. owner email, booking terms)"
            />
          </div>
        </div>

        {fromUnknown ? (
          <p className="text-xs text-muted-foreground">
            Saving approves this fact and resolves the guest’s missing-information report.
          </p>
        ) : null}

        {formError ? (
          <p role="alert" className="text-sm font-medium text-destructive">
            {formError}
          </p>
        ) : null}

        {/* On phones Save sits at the top of the form, where the keyboard can't cover it. */}
        <DialogFooter className="max-md:order-first max-md:flex-row max-md:justify-end">
          <Button type="button" variant="ghost" className="min-h-11 sm:min-h-9" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? <Spinner label="Saving" className="text-current" /> : null}
            {form.status === "draft" ? "Save staff draft" : form.status === "approved" ? "Save guest-facing fact" : "Save archived fact"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
