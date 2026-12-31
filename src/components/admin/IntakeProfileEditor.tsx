import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import {
  appointmentLockedContact, effectiveIntakeFields, type IntakePlacement, type IntakePlacements, type IntakePreferences, type IntakePreference, type PropertyIntakePolicy,
} from "convex/shared/intakeCatalog";
import type { IntakeField } from "convex/shared/intakeRules";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { errorText } from "@/shared/format/errors";
import { GuestDocumentPilotStats } from "./intake/GuestDocumentPilotStats";

type Profile = {
  revision: string;
  catalog: IntakeField[];
  baseline: IntakePreferences;
  preferences: IntakePreferences;
  preset?: IntakePreferences;
  baselinePlacements?: IntakePlacements;
  placements?: IntakePlacements;
  policy?: PropertyIntakePolicy;
};
type Save = (draft: { expectedRevision: string; preferences: IntakePreferences; placements: IntakePlacements }, policy?: PropertyIntakePolicy) => Promise<unknown>;
type Target = "defaults" | "service" | "property";
type AffectedService = { id: Id<"services">; name: string; overrides: IntakePreferences; placements: IntakePlacements };

const stageLabels = { booking: "At booking", beforeService: "Before the service", arrival: "At arrival" };
const placementLabels: Record<IntakePlacement, string> = {
  booking: "At booking · desk, chat and guest",
  beforeService: "Before the service · desk and guest",
  deskBeforeService: "Before the service · desk only",
};
const typeLabels = { text: "Text", count: "Count", date: "Date", boolean: "Yes or no", choice: "Choice" };
const documentLabels = { thaiId: "Thai national ID", passport: "Passport" };
const lockArrival = new Set(["legalName", "documentType", "documentNumber"]);

function ProfilePreview({ fields, property, label }: { fields: IntakeField[]; property: boolean; label: string }) {
  const labels = new Map(fields.map((field) => [field.key, field.label]));
  return (
    <div className="grid gap-2 rounded-md border p-3 text-sm">
      <p className="font-medium">{label}</p>
      {!property ? <p className="text-muted-foreground">{appointmentLockedContact.join(" · ")} · Always required</p> : null}
      {!fields.length ? <p className="text-muted-foreground">No additional questions.</p> : (
        <ul className="grid gap-2">
          {fields.map((field) => (
            <li key={field.key}>
              <span className="font-medium">{field.label}</span>{" "}
              <span className="text-muted-foreground">· {field.required ? "Required" : "Optional"} · {typeLabels[field.type]} · {stageLabels[field.stage]} · {field.stage === "beforeService" && field.audience.includes("guest") ? "Guest provides, desk records" : field.audience.join(", ")}</span>
              {field.fulfillmentAudience ? <p className="text-xs text-muted-foreground">{field.fulfillmentAudience === "assigned" ? "Visible to the assigned service provider and desk" : "Visible to the desk"}</p> : null}
              {field.condition ? <p className="text-xs text-muted-foreground">When {labels.get(field.condition.key)} is {String(field.condition.equals)}</p> : null}
              {field.choices ? <p className="text-xs text-muted-foreground">{field.choices.map((choice) => Object.prototype.hasOwnProperty.call(documentLabels, choice) ? documentLabels[choice as keyof typeof documentLabels] : choice).join(", ")}</p> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ScannerPolicy({ policy, onChange, disabled }: {
  policy: PropertyIntakePolicy;
  onChange: (policy: PropertyIntakePolicy) => void;
  disabled: boolean;
}) {
  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-3 text-sm">
      <legend className="sr-only">Arrival registration policy</legend>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={policy.enabled} onChange={(event) => onChange({ ...policy, enabled: event.target.checked, scanner: { ...policy.scanner, enabled: event.target.checked && policy.scanner.enabled } })} />
        Enable manual occupant registration
      </label>
      {policy.enabled ? (
        <>
          <label className="grid gap-1">
            Guest registration notice
            <Textarea value={policy.notice} maxLength={1000} onChange={(event) => onChange({ ...policy, notice: event.target.value })} />
          </label>
          <label className="grid max-w-48 gap-1">
            Retention period in days
            <Input type="number" min={1} max={365} value={policy.retentionDays || ""} onChange={(event) => onChange({ ...policy, retentionDays: Number(event.target.value) })} />
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={policy.scanner.enabled} onChange={(event) => onChange({ ...policy, scanner: { ...policy.scanner, enabled: event.target.checked } })} />
            Request document scanning for this villa
          </label>
          {policy.scanner.enabled ? (
            <fieldset className="grid gap-1">
              <legend className="mb-1 font-medium">Accepted scanner documents</legend>
              {(["thaiId", "passport"] as const).map((key) => (
                <label key={key} className="flex items-center gap-2">
                  <input type="checkbox" checked={policy.scanner.documents.includes(key)} onChange={(event) => onChange({
                    ...policy, scanner: { ...policy.scanner, documents: event.target.checked ? [...policy.scanner.documents, key] : policy.scanner.documents.filter((document) => document !== key) },
                  })} />
                  {documentLabels[key]}
                </label>
              ))}
            </fieldset>
          ) : null}
        </>
      ) : null}
    </fieldset>
  );
}

function IntakeProfileEditor({ profile, target, save, services, moreServices, onDirtyChange, fold = false }: {
  profile: Profile;
  target: Target;
  save: Save;
  services?: AffectedService[];
  moreServices?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  /** One row that opens, saying how many questions guests are asked (Booking rules). */
  fold?: boolean;
}) {
  const [draft, setDraft] = useState<{ base: Profile; preferences: IntakePreferences; placements: IntakePlacements; policy?: PropertyIntakePolicy } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const heading = useId();
  const property = target === "property";
  const base = draft?.base ?? profile;
  const preferences = draft?.preferences ?? profile.preferences;
  const placements = draft?.placements ?? profile.placements ?? {};
  const policy = draft?.policy ?? profile.policy;
  const stale = draft !== null && draft.base.revision !== profile.revision;
  const affectedKeys = Object.keys(base.baseline).filter((key) =>
    (preferences[key] ?? base.baseline[key]) !== (base.preferences[key] ?? base.baseline[key]));
  const placementKeys = Object.keys(base.baselinePlacements ?? {}).filter((key) =>
    (placements[key] ?? base.baselinePlacements?.[key]) !== (base.placements?.[key] ?? base.baselinePlacements?.[key]));
  const affected = services?.filter((service) => affectedKeys.some((key) => !Object.prototype.hasOwnProperty.call(service.overrides, key)) ||
    placementKeys.some((key) => !Object.prototype.hasOwnProperty.call(service.placements, key) &&
      (service.overrides[key] ?? preferences[key] ?? base.baseline[key]) !== "off")) ?? [];
  const hasDraft = draft !== null;
  useEffect(() => {
    onDirtyChange?.(hasDraft);
    return () => onDirtyChange?.(false);
  }, [hasDraft, onDirtyChange]);

  function update(next: IntakePreferences, nextPolicy = policy, nextPlacements = placements) {
    setSaved(false);
    setError("");
    setDraft({ base, preferences: next, placements: nextPlacements, policy: nextPolicy });
  }

  async function submit() {
    if (busy || !draft || stale) return;
    setBusy(true);
    setError("");
    try {
      await save({ expectedRevision: base.revision, preferences, placements }, policy);
      setDraft(null);
      setSaved(true);
    } catch (cause) {
      setError(cause instanceof ConvexError && typeof cause.data === "object" && cause.data?.code === "INTAKE_PROFILE_CONFLICT"
        ? `Another editor published revision ${String(cause.data.currentRevision)}. Review the current rules before saving.`
        : errorText(cause, "Could not publish guest details."));
    } finally {
      setBusy(false);
    }
  }

  const body = (
    <>
      {target === "defaults" ? <p className="text-sm text-muted-foreground">These questions apply to services that inherit them. Each service also has its own approved questions.</p> : null}
      {target === "service" && Object.keys(base.preset ?? {}).length ? (
        <div className="grid justify-items-start gap-2">
          <p className="text-sm text-muted-foreground">Start with the approved questions for this service, then review and save them.</p>
          <Button type="button" variant="outline" size="sm" disabled={busy || stale} onClick={() => update({ ...preferences, ...base.preset })}>
            Use service preset
          </Button>
        </div>
      ) : null}
      {policy ? <ScannerPolicy policy={policy} disabled={busy || stale} onChange={(next) => update(preferences, next)} /> : null}
      <fieldset disabled={busy || stale} className="grid gap-2">
        <legend className="mb-2 text-sm font-medium">Questions</legend>
        {base.catalog.map((field) => {
          const placementId = `${heading}-${field.key}-placement`;
          return (
            <div key={field.key} className="grid items-center gap-2 rounded-md border p-2 text-sm sm:grid-cols-[1fr_minmax(8rem,auto)]">
              <span>
                <span className="font-medium">{field.label}</span>
                <span className="block text-xs text-muted-foreground">{field.purpose}</span>
              </span>
              {property && lockArrival.has(field.key) ? <span className="text-xs text-muted-foreground">Required · locked</span> : (
                <Select
                  disabled={busy || stale}
                  value={preferences[field.key] ?? "inherit"}
                  onValueChange={(nextValue) => {
                    const next = { ...preferences };
                    const value = nextValue as IntakePreference | "inherit";
                    if (value === "inherit") delete next[field.key];
                    else next[field.key] = value;
                    update(next);
                  }}
                >
                  <SelectTrigger aria-label={field.label + " requirement"} className="w-full min-w-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="inherit">{target === "service" ? "Inherit" : "Default"} ({base.baseline[field.key]})</SelectItem>
                    <SelectItem value="off">Off</SelectItem>
                    <SelectItem value="optional">Optional</SelectItem>
                    <SelectItem value="required">Required</SelectItem>
                  </SelectContent>
                </Select>
              )}
              {!property && (preferences[field.key] ?? base.baseline[field.key]) !== "off" ? (
                <div className="grid gap-1 sm:col-span-2">
                  <label htmlFor={placementId} className="text-xs text-muted-foreground">
                    When to ask for {field.label}
                  </label>
                  <Select
                    disabled={busy || stale}
                    value={placements[field.key] ?? "inherit"}
                    onValueChange={(nextValue) => {
                      const next = { ...placements };
                      const value = nextValue as IntakePlacement | "inherit";
                      if (value === "inherit") delete next[field.key];
                      else next[field.key] = value;
                      update(preferences, policy, next);
                    }}
                  >
                    <SelectTrigger id={placementId} className="w-full min-w-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="inherit">{target === "service" ? "Inherit" : "Default"} ({placementLabels[base.baselinePlacements?.[field.key] ?? "booking"]})</SelectItem>
                      {Object.entries(placementLabels).map(([key, label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
            </div>
          );
        })}
      </fieldset>
      <ProfilePreview fields={effectiveIntakeFields(base.catalog, base.baseline, preferences, { ...base.baselinePlacements, ...placements })} property={property} label="Effective form preview" />
      {target === "defaults" && (affectedKeys.length > 0 || placementKeys.length > 0) ? (
        <div className="text-sm">
          <p className="font-medium">Services affected</p>
          {affected.length ? <ul className="list-inside list-disc">{affected.map((service) => <li key={service.id}>{service.name}</li>)}</ul>
            : <p className="text-muted-foreground">No listed active services inherit these changes.</p>}
          {moreServices ? <p className="text-muted-foreground">Showing the first 100 active services. Other services with inherited rules will also pick up these changes.</p> : null}
        </div>
      ) : null}
      {stale ? (
        <>
          <p role="alert" className="text-sm text-destructive">Another editor published this profile. Compare your draft with the current form, then reload to start from the current revision.</p>
          <ProfilePreview fields={effectiveIntakeFields(profile.catalog, profile.baseline, profile.preferences, { ...profile.baselinePlacements, ...profile.placements })} property={property} label="Current published form" />
          {profile.policy ? (
            <div className="grid gap-1 rounded-md border p-3 text-sm">
              <p>Manual registration {profile.policy.enabled ? "enabled" : "disabled"} · Retention {profile.policy.retentionDays} days</p>
              <p>Scanner {profile.policy.scanner.enabled ? profile.policy.scanner.documents.map((key) => documentLabels[key]).join(", ") : "disabled"}</p>
              {profile.policy.notice ? <p className="break-words">{profile.policy.notice}</p> : null}
            </div>
          ) : null}
        </>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {saved ? <p role="status" className="text-sm text-muted-foreground">Guest details published.</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        {target === "service" ? <Button variant="ghost" type="button" disabled={busy || stale || (!Object.keys(preferences).length && !Object.keys(placements).length)} onClick={() => update({}, policy, {})}>Restore inheritance</Button> : null}
        <Button variant="outline" type="button" disabled={!draft || busy} onClick={() => { setDraft(null); setError(""); }}>{stale ? "Reload current rules" : "Cancel guest details"}</Button>
        <Button type="button" disabled={!draft || busy || stale} onClick={submit}>{busy ? <Spinner className="text-current" /> : null}Save guest details</Button>
      </div>
    </>
  );

  if (fold) {
    const asked = effectiveIntakeFields(profile.catalog, profile.baseline, profile.preferences, { ...profile.baselinePlacements, ...profile.placements }).length;
    return (
      <Disclosure
        data-testid="guest-details"
        label={<span className="font-semibold">Guest details: {asked ? `${asked} extra question${asked === 1 ? "" : "s"}` : "no extra questions"}</span>}
        hint={hasDraft ? <span className="text-destructive">not saved</span> : undefined}
        className="rounded-lg border bg-card px-4"
        contentClassName="grid min-w-0 gap-3 pt-1 pb-4"
      >
        {body}
      </Disclosure>
    );
  }
  return (
    <section aria-labelledby={heading} className="grid min-w-0 gap-3 rounded-lg border bg-card p-4">
      <h2 id={heading} className="font-semibold">{property ? "Arrival registration profile" : "Guest details"}</h2>
      {body}
    </section>
  );
}

export function AppointmentDefaultsEditor({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const defaults = useQuery(api.settings.intakeProfiles.getAppointmentDefaults, {});
  const publish = useMutation(api.settings.intakeProfiles.publishAppointmentDefaults);
  if (!defaults) return <Spinner label="Loading guest details" />;
  return <IntakeProfileEditor fold target="defaults" profile={defaults} save={publish} onDirtyChange={onDirtyChange} services={defaults.services} moreServices={defaults.moreServices} />;
}

export function ServiceIntakeEditor({ serviceId, onDirtyChange }: { serviceId: Id<"services">; onDirtyChange: (dirty: boolean) => void }) {
  const profile = useQuery(api.settings.intakeProfiles.getServiceProfile, { serviceId });
  const publish = useMutation(api.settings.intakeProfiles.publishServiceProfile);
  if (profile === undefined) return <Spinner label="Loading guest details" />;
  if (profile === null) return <p className="text-sm text-muted-foreground">Service is unavailable.</p>;
  return <IntakeProfileEditor target="service" profile={profile} save={(draft) => publish({ ...draft, serviceId })} onDirtyChange={onDirtyChange} />;
}

export function PropertyIntakeEditor({ propertyId, onDirtyChange }: { propertyId: Id<"properties">; onDirtyChange: (dirty: boolean) => void }) {
  const profile = useQuery(api.settings.intakeProfiles.getPropertyProfile, { propertyId });
  const publish = useMutation(api.settings.intakeProfiles.publishPropertyProfile);
  if (profile === undefined) return <Spinner label="Loading arrival registration" />;
  if (profile === null) return <p className="text-sm text-muted-foreground">Villa is unavailable.</p>;
  return (
    <>
      <IntakeProfileEditor target="property" profile={profile} save={(draft, policy) => {
        if (!policy) throw new Error("Missing arrival policy.");
        return publish({ expectedRevision: draft.expectedRevision, preferences: draft.preferences, policy, propertyId });
      }} onDirtyChange={onDirtyChange} />
      <GuestDocumentPilotStats propertyId={propertyId} />
    </>
  );
}
