"use client";

import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import type { GuestSwitches } from "convex/shared/siteSettings";
import { useMutation } from "convex/react";
import { useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { errorText } from "@/lib/staff-bookings";
import { useConfirm } from "./ConfirmDialog";
import { GoogleReviewSettingsCard } from "./GoogleReviewSettings";
import { Section } from "./property-form";

type Saved = Pick<FunctionReturnType<typeof api.settings.settings.get>, keyof GuestSwitches | "cancellationPolicy" | "revision">;

/** Settings › Website, for owners: what guests read about the resort, then the Google review links. */
export function WebsiteSettings({ settings }: { settings: Saved }) {
  return (
    <div className="grid max-w-3xl gap-4">
      <GuestSiteSwitches settings={settings} />
      <GoogleReviewSettingsCard />
    </div>
  );
}

const MODE_HINT: Record<GuestSwitches["siteMode"], string> = {
  demo: "Guests are told this is a demonstration resort, on the Terms and by the AI concierge.",
  live: "The Terms and the AI concierge present your Settings, such as check-in times and the cancellation policy, as the resort's policy.",
};

/** The owner's edits, pinned to the Settings revision they started from. */
type Draft = GuestSwitches & { revision: number };

/**
 * W11 guest switches (settings.update `switches`, owners only). Both start off: demo mode, and no
 * all-in price claim. Going live needs a cancellation policy, because guests are then held to it.
 */
function GuestSiteSwitches({ settings }: { settings: Saved }) {
  const update = useMutation(api.settings.settings.update);
  const confirm = useConfirm();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const form: GuestSwitches = draft ?? { siteMode: settings.siteMode, allInRates: settings.allInRates };
  const changed = form.siteMode !== settings.siteMode || form.allInRates !== settings.allInRates;
  // Someone saved Settings after this draft began: never send it over their change.
  const stale = draft !== null && !pending && draft.revision !== settings.revision;
  const policy = settings.cancellationPolicy.trim();
  const goingLive = form.siteMode === "live" && settings.siteMode !== "live";
  const edit = (change: Partial<GuestSwitches>) => {
    setDraft({ ...form, ...change, revision: draft?.revision ?? settings.revision });
    setMessage(null);
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !changed || stale || pending || (goingLive && !policy)) return;
    if (goingLive && !(await confirm({
      title: "Switch the website to live?",
      description: `Guests stop seeing the demonstration notice. The Terms and the AI concierge present your Settings as the resort's policy, including this cancellation policy: “${policy}”`,
      confirmLabel: "Go live",
    }))) return;
    setPending(true);
    try {
      await update({ expectedRevision: draft.revision, switches: { siteMode: draft.siteMode, allInRates: draft.allInRates } });
      setDraft(null);
      setMessage({ error: false, text: "Saved." });
    } catch (error) {
      setMessage({ error: true, text: errorText(error, "Could not save. Try again.") });
    } finally {
      setPending(false);
    }
  }

  return (
    <Section title="Guest website" description="Both start off. Each change is kept in Settings history.">
      <form onSubmit={(event) => void submit(event)} className="grid gap-5">
        <div className="grid gap-2">
          <span id="website-mode" className="text-sm font-medium">Site mode</span>
          <ToggleGroup variant="segmented" value={form.siteMode} onValueChange={(siteMode) => edit({ siteMode })} disabled={pending} aria-labelledby="website-mode" aria-describedby="website-mode-hint" className="w-fit">
            <ToggleGroupItem value="demo" className="min-h-11 px-4">Demo</ToggleGroupItem>
            <ToggleGroupItem value="live" className="min-h-11 px-4">Live</ToggleGroupItem>
          </ToggleGroup>
          <p id="website-mode-hint" className="text-xs text-muted-foreground">{MODE_HINT[form.siteMode]}</p>
          {goingLive && !policy ? (
            <Alert variant="warning"><AlertDescription>Add a cancellation policy under Business before going live.</AlertDescription></Alert>
          ) : null}
        </div>
        <label htmlFor="website-all-in" className="flex min-h-11 items-center justify-between gap-4">
          <span className="grid gap-1">
            <span id="website-all-in-label" className="text-sm font-medium">Nightly rates include VAT and service charge</span>
            <span id="website-all-in-hint" className="text-xs text-muted-foreground">Turn on only if every villa’s nightly rate already includes both. Guests then read that prices are all-in.</span>
          </span>
          <Switch id="website-all-in" checked={form.allInRates} onCheckedChange={(allInRates) => edit({ allInRates })} disabled={pending} aria-labelledby="website-all-in-label" aria-describedby="website-all-in-hint" />
        </label>
        {stale ? (
          <Alert variant="destructive">
            <AlertDescription className="grid gap-2">
              <span>Settings changed while you were editing. Load the latest values, then make your change again.</span>
              <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => { setDraft(null); setMessage(null); }}>Load latest</Button>
            </AlertDescription>
          </Alert>
        ) : message ? (
          message.error
            ? <Alert variant="destructive"><AlertDescription>{message.text}</AlertDescription></Alert>
            : <p role="status" className="text-sm text-muted-foreground">{message.text}</p>
        ) : null}
        <div>
          <Button type="submit" disabled={pending || !changed || stale || (goingLive && !policy)}>{pending ? "Saving…" : "Save"}</Button>
        </div>
      </form>
    </Section>
  );
}
