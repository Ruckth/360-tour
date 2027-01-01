import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { hasOwnCancellationPolicy, LIVE_POLICY_ERROR, type GuestInfoSwitches, type GuestSwitches } from "convex/shared/siteSettings";
import { useMutation } from "convex/react";
import { useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { errorText } from "@/shared/format/errors";
import { useConfirm } from "./ConfirmDialog";
import { GoogleReviewSettingsCard } from "./GoogleReviewSettings";
import { Section } from "./property-form";

type Switches = GuestSwitches & GuestInfoSwitches;
type Saved = Pick<FunctionReturnType<typeof api.settings.settings.get>, keyof Switches | "cancellationPolicy" | "revision">;

/** Settings › Website, for owners: what guests read about the resort, then the Google review links. */
export function WebsiteSettings({ settings }: { settings: Saved }) {
  return (
    <div className="grid max-w-3xl gap-4">
      <GuestSiteSwitches settings={settings} />
      <GoogleReviewSettingsCard />
    </div>
  );
}

/** The on/off guest switches, by their Settings label. */
const SWITCH_LABELS = {
  allInRates: "Nightly rates include VAT and service charge",
  guestFaq: "FAQ page",
  guestPolicyPanels: "Good to know panels",
} as const satisfies Record<Exclude<keyof Switches, "siteMode">, string>;

/** For the Settings history Restore question: how restoring `snapshot` changes the guest switches, if at all. */
export function restoredSwitchesNote(snapshot: unknown, current: Switches): string {
  const restored = (typeof snapshot === "object" && snapshot !== null ? snapshot : {}) as Partial<Record<keyof Switches, unknown>>;
  const { siteMode } = restored;
  return [
    (siteMode === "demo" || siteMode === "live") && siteMode !== current.siteMode ? ` This also sets the guest website to ${siteMode === "live" ? "Live" : "Demo"}.` : "",
    ...(Object.keys(SWITCH_LABELS) as Array<keyof typeof SWITCH_LABELS>).map((key) => {
      const value = restored[key];
      return typeof value === "boolean" && value !== current[key] ? ` It also turns ${value ? "on" : "off"} “${SWITCH_LABELS[key]}”.` : "";
    }),
  ].join("");
}

const MODE_HINT: Record<GuestSwitches["siteMode"], string> = {
  demo: "Guests are told this is a demonstration resort, on the Terms and by the AI concierge.",
  live: "The Terms and the AI concierge present your Settings, such as check-in times and the cancellation policy, as the resort's policy.",
};

/** The owner's edits, with the saved switches they started from. */
type Draft = { values: Switches; base: Switches };

/**
 * W11 + W10a guest switches (settings.update `switches`, owners only). All start off: demo mode, no
 * all-in price claim, no FAQ page and no Good to know panels. Going live needs the owner's own
 * cancellation policy, because guests are then held to it; settings.update refuses it too.
 */
function GuestSiteSwitches({ settings }: { settings: Saved }) {
  const update = useMutation(api.settings.settings.update);
  const confirm = useConfirm();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const saved: Switches = { siteMode: settings.siteMode, allInRates: settings.allInRates, guestFaq: settings.guestFaq, guestPolicyPanels: settings.guestPolicyPanels };
  const form = draft?.values ?? saved;
  const differs = (a: Switches, b: Switches) => (Object.keys(saved) as Array<keyof Switches>).some((key) => a[key] !== b[key]);
  const changed = differs(form, saved);
  // Someone changed the switches after this draft began: never send it over their change. Other
  // Settings saves, such as the Google links below, leave the draft alone.
  const stale = draft !== null && !pending && differs(draft.base, saved);
  const policy = settings.cancellationPolicy.trim();
  const goingLive = form.siteMode === "live" && saved.siteMode !== "live";
  const needsPolicy = goingLive && !hasOwnCancellationPolicy(policy);
  const edit = (change: Partial<Switches>) => {
    setDraft({ values: { ...form, ...change }, base: draft?.base ?? saved });
    setMessage(null);
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || !changed || stale || pending || needsPolicy) return;
    if (goingLive && !(await confirm({
      title: "Switch the website to live?",
      description: `Guests stop seeing the demonstration notice. The Terms and the AI concierge present your Settings as the resort's policy, including this cancellation policy: “${policy}”`,
      confirmLabel: "Go live",
    }))) return;
    setPending(true);
    try {
      await update({ expectedRevision: settings.revision, switches: draft.values });
      setDraft(null);
      setMessage({ error: false, text: "Saved." });
    } catch (error) {
      setMessage({ error: true, text: errorText(error, "Could not save. Try again.") });
    } finally {
      setPending(false);
    }
  }

  return (
    <Section title="Guest website" description="Every switch starts off. Each change is kept in Settings history.">
      <form onSubmit={(event) => void submit(event)} className="grid gap-5">
        <div className="grid gap-2">
          <span id="website-mode" className="text-sm font-medium">Site mode</span>
          <ToggleGroup variant="segmented" value={form.siteMode} onValueChange={(siteMode) => edit({ siteMode })} disabled={pending} aria-labelledby="website-mode" aria-describedby="website-mode-hint" className="w-fit">
            <ToggleGroupItem value="demo" className="min-h-11 px-4">Demo</ToggleGroupItem>
            <ToggleGroupItem value="live" className="min-h-11 px-4">Live</ToggleGroupItem>
          </ToggleGroup>
          <p id="website-mode-hint" className="text-xs text-muted-foreground">{MODE_HINT[form.siteMode]}</p>
          {needsPolicy ? (
            <Alert variant="warning"><AlertDescription>{LIVE_POLICY_ERROR}</AlertDescription></Alert>
          ) : null}
        </div>
        <label htmlFor="website-all-in" className="flex min-h-11 items-center justify-between gap-4">
          <span className="grid gap-1">
            <span id="website-all-in-label" className="text-sm font-medium">Nightly rates include VAT and service charge</span>
            <span id="website-all-in-hint" className="text-xs text-muted-foreground">Turn on only if every villa’s nightly rate already includes both. Guests then read that prices are all-in.</span>
          </span>
          <Switch id="website-all-in" checked={form.allInRates} onCheckedChange={(allInRates) => edit({ allInRates })} disabled={pending} aria-labelledby="website-all-in-label" aria-describedby="website-all-in-hint" />
        </label>
        <label htmlFor="website-faq" className="flex min-h-11 items-center justify-between gap-4">
          <span className="grid gap-1">
            <span id="website-faq-label" className="text-sm font-medium">{SWITCH_LABELS.guestFaq}</span>
            <span id="website-faq-hint" className="text-xs text-muted-foreground">Publishes the guest FAQ page, built from your Settings, and lets the website link to it.</span>
          </span>
          <Switch id="website-faq" checked={form.guestFaq} onCheckedChange={(guestFaq) => edit({ guestFaq })} disabled={pending} aria-labelledby="website-faq-label" aria-describedby="website-faq-hint" />
        </label>
        <label htmlFor="website-policy-panels" className="flex min-h-11 items-center justify-between gap-4">
          <span className="grid gap-1">
            <span id="website-policy-panels-label" className="text-sm font-medium">{SWITCH_LABELS.guestPolicyPanels}</span>
            <span id="website-policy-panels-hint" className="text-xs text-muted-foreground">Shows guests check-in and check-out times, the cancellation policy and ways to pay in a short panel.</span>
          </span>
          <Switch id="website-policy-panels" checked={form.guestPolicyPanels} onCheckedChange={(guestPolicyPanels) => edit({ guestPolicyPanels })} disabled={pending} aria-labelledby="website-policy-panels-label" aria-describedby="website-policy-panels-hint" />
        </label>
        {stale ? (
          <Alert variant="destructive">
            <AlertDescription className="grid gap-2">
              <span>These switches changed while you were editing. Load the latest values, then make your change again.</span>
              <Button type="button" variant="ghost" size="sm" className="w-fit min-h-11 underline underline-offset-4" onClick={() => { setDraft(null); setMessage(null); }}>Load latest</Button>
            </AlertDescription>
          </Alert>
        ) : message ? (
          message.error
            ? <Alert variant="destructive"><AlertDescription>{message.text}</AlertDescription></Alert>
            : <p role="status" className="text-sm text-muted-foreground">{message.text}</p>
        ) : null}
        <div>
          <Button type="submit" disabled={pending || !changed || stale || needsPolicy}>{pending ? "Saving…" : "Save"}</Button>
        </div>
      </form>
    </Section>
  );
}
