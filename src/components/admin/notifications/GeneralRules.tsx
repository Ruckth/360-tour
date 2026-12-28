import { api } from "convex/_generated/api";
import { APPS, type NotificationConfig } from "convex/shared/notifications/types";
import { useQuery } from "convex/react";
import { Card } from "@/components/ui/card";
import { Disclosure } from "@/components/ui/disclosure";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { TimePicker } from "@/components/ui/time-picker";
import { AppMark, AppOrder, useNotReady } from "./AppOrder";
import type { Change } from "./MessagesCard";
import { APP_NAMES, count, resultWords, type Ready } from "./words";

const WAITS = [0, 15, 30, 60, 120];
const waitWords = (minutes: number) => !minutes ? "Try the next app only if sending fails" : `Try the next app after ${minutes % 60 ? count(minutes, "minute") : count(minutes / 60, "hour")}`;

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <span className="min-w-0 flex-1 basis-40">
        <span className="block font-medium">{label}</span>
        {hint ? <span className="block text-[13px] text-muted-foreground">{hint}</span> : null}
      </span>
      {children}
    </div>
  );
}

function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, string, string?][]; onChange: (value: T) => void }) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as T)}>
      <SelectTrigger aria-label={label} className="min-h-11 w-full sm:w-72"><SelectValue /></SelectTrigger>
      <SelectContent>{options.map(([option, words, detail]) => <SelectItem key={option} value={option} detail={detail} className="pointer-coarse:min-h-11">{words}</SelectItem>)}</SelectContent>
    </Select>
  );
}

/** What every message follows. Closed at first: the usual settings suit most resorts. */
export function GeneralRules({ config, ready, tells, readOnly, onChange }: { config: NotificationConfig; ready: Ready; tells: Ready; readOnly: boolean; onChange: (change: Change) => void }) {
  const set = (patch: Partial<NotificationConfig>) => onChange((old) => ({ ...old, ...patch }));
  const saved = useQuery(api.notifications.settings.get, {})?.config.allowed, notReady = useNotReady();
  const waits = [...new Set([...WAITS, config.waitMinutes])].sort((a, b) => a - b);
  return (
    <Card className="min-w-0 px-4 py-1 sm:px-5 lg:px-6">
      <Disclosure label="General rules" hint="Quiet hours, language and the usual app order" lazy="first-open" contentClassName="pb-4">
        <fieldset disabled={readOnly} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 pt-2">
          <Row label="Quiet hours" hint={config.clock === "guest" ? "Timed messages wait for daytime, here and at the guest's home." : "Timed messages wait for daytime at the resort."}>
            <Switch aria-label="Quiet hours" checked={config.quiet.on} disabled={readOnly} onCheckedChange={(on) => set({ quiet: { ...config.quiet, on } })} />
          </Row>
          {config.quiet.on ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>From</span>
              <TimePicker label="Quiet hours start" variant="compact" disabled={readOnly} value={config.quiet.from} onValueChange={(from) => set({ quiet: { ...config.quiet, from } })} />
              <span>to</span>
              <TimePicker label="Quiet hours end" variant="compact" disabled={readOnly} value={config.quiet.to} onValueChange={(to) => set({ quiet: { ...config.quiet, to } })} />
            </div>
          ) : null}
          <Row label="Daytime where?">
            <Choice label="Daytime where" value={config.clock} onChange={(clock) => set({ clock })} options={[["guest", "Here and at the guest's home", "During the stay, only daytime here counts."], ["resort", "At the resort only"]]} />
          </Row>
          <Row label="Which language?">
            <Choice label="Which language" value={config.language} onChange={(language) => set({ language })} options={[["guest", "The guest's own"], ["en", "Always English"]]} />
          </Row>
          <Row label="Between two messages to one guest">
            <Choice label="Time between two messages" value={String(config.gapHours)} onChange={(hours) => set({ gapHours: Number(hours) })}
              options={[...new Set([0, 1, 2, 3, 4, 6, 12, config.gapHours])].sort((a, b) => a - b).map((hours) => [String(hours), hours ? `At least ${count(hours, "hour")}` : "No wait"])} />
          </Row>
          <Row label="If a message does not arrive">
            <Choice label="When to try the next app" value={String(config.waitMinutes)} onChange={(minutes) => set({ waitMinutes: Number(minutes) })} options={waits.map((minutes) => [String(minutes), waitWords(minutes)])} />
          </Row>
          <Row label="Start with the app the guest booked from">
            <Switch aria-label="Start with the app the guest booked from" checked={config.ownFirst} disabled={readOnly} onCheckedChange={(ownFirst) => set({ ownFirst })} />
          </Row>
          <div role="group" aria-label="Apps we may use" className="grid gap-1 border-t border-border pt-4">
            <p className="font-semibold">Apps we may use</p>
            {APPS.map((app) => (
              <div key={app} className="flex min-h-11 items-center justify-between gap-4">
                <span className="flex min-w-0 items-center gap-2"><AppMark app={app} />{APP_NAMES[app]}</span>
                <span className="flex items-center gap-3">
                  {ready[app] ? null : <span id={`not-ready-${app}`} className="text-[13px] text-muted-foreground">{notReady(app)}</span>}
                  {/* One that is on can always be turned off, also when it can't be used now. Until that is saved, it can be turned on again. */}
                  {ready[app] || config.allowed[app] || saved?.[app]
                    ? <Switch aria-label={`Use ${APP_NAMES[app]}`} aria-describedby={ready[app] ? undefined : `not-ready-${app}`} checked={config.allowed[app]} disabled={readOnly} onCheckedChange={(on) => set({ allowed: { ...config.allowed, [app]: on } })} />
                    : null}
                </span>
              </div>
            ))}
          </div>
          <div className="grid min-w-0 gap-2 border-t border-border pt-4">
            <p className="font-semibold">Usual app order</p>
            <AppOrder label="Usual app order for guests" plan={config.usual.guest} allowed={config.allowed} ready={ready} onChange={(guest) => set({ usual: { ...config.usual, guest } })} />
            <p className="text-sm">{resultWords(config.usual.guest, config, ready, tells)}</p>
          </div>
        </fieldset>
      </Disclosure>
    </Card>
  );
}
