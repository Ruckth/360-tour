import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc } from "convex/_generated/dataModel";
import { MESSAGE_LANGUAGE_NAMES, MESSAGE_LANGUAGES, type MessageLanguage } from "convex/shared/guestProfileOptions";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Textarea } from "@/components/ui/textarea";
import { useConfirm } from "./ConfirmDialog";
import { ConflictNotice } from "./ConflictNotice";
import { Field, SaveBar, Section, useSaver } from "./property-form";
import { useLiveDraft } from "./use-live-draft";

type Property = Doc<"properties">;
type Language = Exclude<MessageLanguage, "en">;

const LANGUAGES = MESSAGE_LANGUAGES.filter((code): code is Language => code !== "en");
const englishNames = new Intl.DisplayNames(["en"], { type: "language" });
const entryFor = (property: Property, code: Language) =>
  property.translations?.find((entry) => entry.locale.toLowerCase() === code.toLowerCase());
const textLines = (value: string) => value.split("\n").map((line) => line.trim()).filter(Boolean);

/** The villa's copy in the other languages, one language at a time. Empty fields change nothing for guests. */
export function VillaTranslations({ property, onDirtyChange }: { property: Property; onDirtyChange: (dirty: boolean) => void }) {
  const confirm = useConfirm();
  const [language, setLanguage] = useState<Language>("th");
  const [dirty, setDirty] = useState(false);
  const report = useCallback((next: boolean) => { setDirty(next); onDirtyChange(next); }, [onDirtyChange]);

  async function choose(next: Language) {
    if (dirty && !(await confirm({ title: "Discard your changes?", description: `The ${englishNames.of(language)} text isn't saved.`, confirmLabel: "Discard", destructive: true }))) return;
    report(false);
    setLanguage(next);
  }

  return (
    <Section title="Other languages" description="Write the villa's text for guests who read another language. Leave a box empty to keep what guests see now.">
      <div className="grid gap-4">
        <Field label="Language" htmlFor="pr-language" className="max-w-xs">
          <SelectField
            id="pr-language"
            value={language}
            onValueChange={(code) => void choose(code as Language)}
            options={LANGUAGES.map((code) => ({
              value: code,
              label: `${englishNames.of(code)} (${MESSAGE_LANGUAGE_NAMES[code]})${entryFor(property, code) ? " · written" : ""}`,
            }))}
          />
        </Field>
        {property.contentEditedAt ? (
          <p className="text-sm text-muted-foreground">This villa&apos;s English was edited earlier, so empty languages show the English.</p>
        ) : null}
        <TranslationForm key={language} property={property} language={language} onDirtyChange={report} />
        {property.status === "active" ? (
          <a href={`/${language}/rooms/${property.slug}`} target="_blank" rel="noreferrer" className="inline-flex min-h-11 w-fit items-center text-sm underline underline-offset-4">
            See the guest page in {englishNames.of(language)}
          </a>
        ) : null}
      </div>
    </Section>
  );
}

function TranslationForm({ property, language, onDirtyChange }: { property: Property; language: Language; onDirtyChange: (dirty: boolean) => void }) {
  const setTranslation = useMutation(api.catalog.adminProperties.setTranslation);
  const stored = entryFor(property, language);
  const form = useLiveDraft(
    { tagline: stored?.tagline ?? "", description: stored?.description ?? "", amenities: stored?.amenities?.join("\n") ?? "" },
    0,
    (key, value) => (key === "amenities" ? textLines(value).join("\n") : value.trim()),
  );
  const saver = useSaver();
  const unsaved = form.mine.length > 0;
  useEffect(() => onDirtyChange(unsaved), [unsaved, onDirtyChange]);
  const save = { ...saver, saved: saver.saved && !unsaved };
  const body = (values: typeof form.draft) => ({ tagline: values.tagline, description: values.description, amenities: textLines(values.amenities) });

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!unsaved) return;
    void saver.run(() => form.send(form.draft, () => setTranslation({ propertyId: property._id, locale: language, ...body(form.draft), expected: body(form.base) })));
  }

  return (
    <form onSubmit={submit} lang={language} className="grid gap-4">
      {form.clash.length ? <ConflictNotice onReload={form.keepMine}>Someone else changed this language too.</ConflictNotice> : null}
      <Field label="Tagline" htmlFor="tr-tagline">
        <Input id="tr-tagline" value={form.draft.tagline} onChange={(event) => form.set("tagline", event.target.value)} />
      </Field>
      <Field label="Description" htmlFor="tr-description">
        <Textarea id="tr-description" value={form.draft.description} onChange={(event) => form.set("description", event.target.value)} className="min-h-24" />
      </Field>
      <Field label="Amenities (one per line)" htmlFor="tr-amenities">
        <Textarea id="tr-amenities" value={form.draft.amenities} onChange={(event) => form.set("amenities", event.target.value)} className="min-h-28" />
      </Field>
      <SaveBar save={save} label="Save language" />
    </form>
  );
}
