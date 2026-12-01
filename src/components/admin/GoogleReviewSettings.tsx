"use client";

import { api } from "convex/_generated/api";
import { cleanGoogleReviewSettings, type GoogleReviewSettings } from "convex/shared/googleReviews";
import { useMutation, useQuery } from "convex/react";
import { useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldLabel as Label } from "@/components/ui/label";
import { errorText } from "@/lib/staff-bookings";
import { Section } from "./property-form";
import { HistoryDisclosure, RecordHistoryPanel } from "./RecordHistoryPanel";

const FIELDS = [
  { key: "readUrl", label: "Read reviews link", hint: "Your Google Maps listing, where guests read reviews." },
  { key: "writeUrl", label: "Write a review link", hint: "Business Profile › Read reviews › Get more reviews › Copy." },
  { key: "placeId", label: "Place ID", hint: "Optional. Saved for a later Google reviews box; never shown to guests." },
] as const;

/**
 * Our Google listing for guests: the review links and the switch that shows "Read our reviews on
 * Google" on villa pages. Nothing is copied from Google. Only owners save (`readOnly` otherwise).
 */
export function GoogleReviewSettingsCard({ readOnly = false }: { readOnly?: boolean }) {
  const saved = useQuery(api.settings.googleReviews.get, {});
  const save = useMutation(api.settings.googleReviews.save);
  const [draft, setDraft] = useState<GoogleReviewSettings | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [pending, setPending] = useState(false);

  if (saved === undefined) {
    return (
      <Section title="Google reviews">
        <p role="status" className="text-sm text-muted-foreground">Loading Google review settings…</p>
      </Section>
    );
  }
  const { revision, ...values } = saved;
  const form = draft ?? values;
  const edit = (change: Partial<GoogleReviewSettings>) => {
    setDraft({ ...form, ...change });
    setMessage(null);
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const checked = cleanGoogleReviewSettings(form);
    if (checked.error !== null) return setMessage({ error: true, text: checked.error });
    setPending(true);
    try {
      await save({ expectedRevision: revision, ...checked.value });
      setDraft(null);
      setMessage({ error: false, text: "Google review settings saved." });
    } catch (error) {
      setMessage({ error: true, text: errorText(error, "Could not save the Google review settings. Try again.") });
    } finally {
      setPending(false);
    }
  }

  return (
    <Section
      title="Google reviews"
      description="Guests read and write reviews on Google. We link to your listing and store nothing from Google."
    >
      <form onSubmit={(event) => void submit(event)} className="grid gap-4">
        {FIELDS.map(({ key, label, hint }) => (
          <div key={key} className="grid gap-1.5">
            <Label htmlFor={`google-${key}`}>{label}</Label>
            <Input
              id={`google-${key}`}
              value={form[key]}
              inputMode={key === "placeId" ? "text" : "url"}
              autoComplete="off"
              spellCheck={false}
              disabled={readOnly || pending}
              aria-describedby={`google-${key}-hint`}
              onChange={(event) => edit({ [key]: event.target.value })}
            />
            <p id={`google-${key}-hint`} className="text-xs text-muted-foreground">{hint}</p>
          </div>
        ))}
        <label className="flex min-h-11 items-center gap-3 text-sm text-foreground">
          <input
            type="checkbox"
            className="size-4 accent-foreground"
            checked={form.showLink}
            disabled={readOnly || pending}
            onChange={(event) => edit({ showLink: event.target.checked })}
          />
          Show “Read our reviews on Google” on villa pages
        </label>
        {message ? (
          message.error ? (
            <Alert variant="destructive"><AlertDescription>{message.text}</AlertDescription></Alert>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">{message.text}</p>
          )
        ) : null}
        {readOnly ? null : (
          <div>
            <Button type="submit" disabled={pending || draft === null}>{pending ? "Saving…" : "Save Google settings"}</Button>
          </div>
        )}
      </form>
      <HistoryDisclosure>
        <RecordHistoryPanel entityType="googleReviews" entityId="default" title="Google review settings history" />
      </HistoryDisclosure>
    </Section>
  );
}
