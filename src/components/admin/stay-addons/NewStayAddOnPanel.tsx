import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { PhotoPickerButton } from "@/components/admin/PhotoPickerButton";
import { usePhotoDraft } from "@/components/admin/usePhotoDraft";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/shared/format/errors";
import { AddOnThumb, StayAddOnFieldsForm } from "./StayAddOnFieldsForm";
import {
  emptyDraft,
  focusHeadingIfCompactViewport,
  validateNewDraft,
  type AddOnFormDraft,
  type CatalogueProperty,
  type FormFieldErrors,
} from "./stayAddOnForm";

export function NewStayAddOnPanel({
  properties,
  focusSignal = 0,
  onCreated,
  onCancel,
}: {
  properties: readonly CatalogueProperty[];
  focusSignal?: number;
  onCreated: (id: Id<"stayAddOns">) => void;
  onCancel: () => void;
}) {
  const createStayAddOn = useMutation(api.bookings.stayAddOns.createStayAddOn);
  const photo = usePhotoDraft();
  const fieldPrefix = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);

  const [draft, setDraft] = useState<AddOnFormDraft>(() => emptyDraft(properties));
  const [saving, setSaving] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState("");
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FormFieldErrors>({});

  useEffect(() => {
    if (focusSignal > 0) {
      focusHeadingIfCompactViewport(headingRef.current);
    }
  }, [focusSignal]);

  function handleFieldsChange(patch: Partial<AddOnFormDraft>) {
    setFieldErrors((prev) => {
      const next = { ...prev };
      if ("name" in patch) delete next.name;
      if ("description" in patch) delete next.description;
      if ("priceText" in patch) delete next.price;
      if ("limitKind" in patch || "maxPerStayText" in patch) delete next.maxPerStay;
      if ("limitKind" in patch || "maxByPropertyText" in patch) delete next.maxByProperty;
      if ("propertyScope" in patch || "propertyIds" in patch) delete next.propertyIds;
      return next;
    });

    setDraft((curr) => {
      const next = { ...curr, ...patch };
      if (patch.propertyScope === "selected" && curr.propertyIds.length === 0) {
        const activeVillas = properties.filter((p) => !p.archived);
        next.propertyIds = activeVillas.slice(0, 1).map((p) => p._id);
      } else if (patch.propertyScope === "all") {
        next.propertyIds = [];
      }
      return next;
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");

    const validated = validateNewDraft(draft, properties);
    if (!validated.ok) {
      setFieldErrors(validated.fieldErrors);
      return;
    }
    setFieldErrors({});

    setSaving(true);
    try {
      const createdId = await photo.save((imageStorageId) =>
        createStayAddOn({
          ...validated.payload,
          imageStorageId: imageStorageId ?? undefined,
        }),
      );
      onCreated(createdId);
    } catch (err) {
      setError(errorText(err, "Could not create stay add-on."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="min-w-0 overflow-hidden p-0">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3.5 sm:px-5">
        <div className="min-w-0">
          <h3
            ref={headingRef}
            tabIndex={-1}
            className="rounded-xs text-base font-semibold text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            New stay add-on
          </h3>
          <p className="text-xs text-muted-foreground">
            Once created, changes save automatically as you edit.
          </p>
        </div>
      </div>
      <form onSubmit={handleSubmit} noValidate className="min-w-0 p-4 sm:p-5">
        <StayAddOnFieldsForm
          draft={draft}
          properties={properties}
          isNew
          disabled={saving || photoBusy}
          fieldPrefix={fieldPrefix}
          validationError={error}
          fieldErrors={fieldErrors}
          onChange={handleFieldsChange}
          photoControl={
            <div className="grid gap-1">
              <PhotoPickerButton
                label
                shape="rounded-lg"
                photoUrl={photo.url}
                name={draft.name}
                unnamed="new stay add-on"
                thumb={<AddOnThumb imageUrl={photo.url} name={draft.name} className="size-12" />}
                title="Stay add-on photo"
                description="Shown to guests in My trip and after booking."
                disabled={saving}
                onPhoto={photo.choose}
                onRemove={photo.remove}
                onError={setPhotoError}
                onBusyChange={setPhotoBusy}
              />
              {photoError ? (
                <p role="alert" className="text-xs text-destructive">
                  {photoError}
                </p>
              ) : null}
            </div>
          }
        />

        <div className="mt-6 flex flex-wrap justify-end gap-2 border-t border-border pt-4">
          <Button type="button" variant="outline" size="sm" disabled={saving || photoBusy} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={saving || photoBusy}>
            {saving ? <Spinner className="text-current" label="Creating" /> : null}
            {saving ? "Creating…" : "Create add-on"}
          </Button>
        </div>
      </form>
    </Card>
  );
}
