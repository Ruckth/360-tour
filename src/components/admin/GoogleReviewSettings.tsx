import { api } from "convex/_generated/api";
import { cleanGoogleReviewSettings, googleReviewUrl, type GoogleReviewSettings } from "convex/shared/googleReviews";
import { useMutation, useQuery } from "convex/react";
import { useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FieldLabel as Label } from "@/components/ui/label";
import { errorText } from "@/shared/format/errors";
import { Section } from "./property-form";
import { HistoryDisclosure, RecordHistoryPanel } from "./RecordHistoryPanel";

const FIELDS = [
  { key: "readUrl", label: "Read reviews link", hint: "Google Maps › your listing › Share › Copy link (maps.app.goo.gl/…), or your Business Profile link (g.page/r/…)." },
  { key: "writeUrl", label: "Write a review link", hint: "Business Profile › Read reviews › Get more reviews › Copy (g.page/r/…/review)." },
  { key: "placeId", label: "Place ID", hint: "Optional. Saved for a later Google reviews box; never shown to guests." },
] as const;

/** The owner's edits, with the saved values they started from. */
type Draft = { values: GoogleReviewSettings; base: GoogleReviewSettings; linksChecked: boolean };

/**
 * Our Google listing for guests: the review links and the switch that shows "Read our reviews on
 * Google" on villa pages. Nothing is copied from Google. Only owners save (`readOnly` otherwise).
 */
export function GoogleReviewSettingsCard({ readOnly = false }: { readOnly?: boolean }) {
  const saved = useQuery(api.settings.googleReviews.get, {});
  const save = useMutation(api.settings.googleReviews.save);
  const [draft, setDraft] = useState<Draft | null>(null);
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
  const form = draft?.values ?? values;
  // Someone changed these settings after this draft began: never send it over their change. Other
  // Settings saves, such as the guest website switches, leave the draft alone.
  const stale = draft !== null && !pending && (Object.keys(values) as (keyof GoogleReviewSettings)[]).some((key) => draft.base[key] !== values[key]);
  // Share links are opaque, so the owner opens them before guests see them.
  const needsCheck = form.showLink && (!values.showLink || form.readUrl.trim() !== values.readUrl || form.writeUrl.trim() !== values.writeUrl);
  const edit = (change: Partial<GoogleReviewSettings>, linksChecked = false) => {
    setDraft({ values: { ...form, ...change }, base: draft?.base ?? values, linksChecked });
    setMessage(null);
  };
  const reload = () => {
    setDraft(null);
    setMessage(null);
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || stale) return;
    const checked = cleanGoogleReviewSettings(form);
    if (checked.error !== null) return setMessage({ error: true, text: checked.error });
    if (needsCheck && !draft.linksChecked) {
      return setMessage({ error: true, text: "Open each link and confirm where it goes before showing it to guests." });
    }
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
        {FIELDS.map(({ key, label, hint }) => {
          const link = key === "placeId" ? null : googleReviewUrl(form[key], key, form.placeId);
          return (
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
                onChange={(event) => edit({ [key]: event.target.value }, key === "placeId" && (draft?.linksChecked ?? false))}
              />
              <p id={`google-${key}-hint`} className="text-xs text-muted-foreground">
                {hint}
                {link ? (
                  <>
                    {" "}
                    <a href={link} target="_blank" rel="noopener noreferrer" className="font-medium text-foreground underline underline-offset-2">
                      Open to check<span className="sr-only"> (opens in a new tab)</span>
                    </a>
                  </>
                ) : null}
              </p>
            </div>
          );
        })}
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
        {needsCheck && !readOnly ? (
          <label className="flex min-h-11 items-center gap-3 text-sm text-foreground">
            <input
              type="checkbox"
              name="linksChecked"
              className="size-4 shrink-0 accent-foreground"
              checked={draft?.linksChecked ?? false}
              disabled={pending}
              onChange={(event) => edit({}, event.target.checked)}
            />
            I opened the links: the read link shows our own Google listing, and the write link opens Google’s review form.
          </label>
        ) : null}
        {stale ? (
          <Alert variant="destructive">
            <AlertDescription className="grid gap-2">
              <span>These settings changed while you were editing. Load the latest values, then make your change again.</span>
              <Button type="button" variant="ghost" size="sm" className="w-fit min-h-11 underline underline-offset-4" onClick={reload}>Load latest</Button>
            </AlertDescription>
          </Alert>
        ) : message ? (
          message.error ? (
            <Alert variant="destructive"><AlertDescription>{message.text}</AlertDescription></Alert>
          ) : (
            <p role="status" className="text-sm text-muted-foreground">{message.text}</p>
          )
        ) : null}
        {readOnly ? null : (
          <div>
            <Button type="submit" disabled={pending || draft === null || stale}>{pending ? "Saving…" : "Save Google settings"}</Button>
          </div>
        )}
      </form>
      <div className="mt-5">
        <HistoryDisclosure>
          <RecordHistoryPanel entityType="googleReviews" entityId="default" title="Google review settings history" />
        </HistoryDisclosure>
      </div>
    </Section>
  );
}
