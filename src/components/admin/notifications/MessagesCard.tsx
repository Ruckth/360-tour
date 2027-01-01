import { api } from "convex/_generated/api";
import { MESSAGE_NAMES } from "convex/shared/notifications/names";
import type { MessageTime } from "convex/shared/notifications/rules";
import { MAX_DAYS, MESSAGE_KINDS, type MessageId, type MessageSetting, type NotificationConfig } from "convex/shared/notifications/types";
import { useQuery } from "convex/react";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { flushSync } from "react-dom";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button } from "@/components/ui/button";
import { NumberField } from "@/components/admin/marketing/MarketingBits";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { TimePicker } from "@/components/ui/time-picker";
import { AppMark, AppOrder } from "./AppOrder";
import { MessagePreview } from "./MessagePreview";
import { peopleWords, StaffEditor, StaffFailed, staffPlan } from "./StaffMessages";
import { StayWeekRail } from "./StayWeekRail";
import { anchorWords, APP_NAMES, crowdedWords, hasSameTimes, isTimed, MESSAGE_GROUPS, planOf, sameTime, staffApps, usedApps, whenWords, type Ready } from "./words";

export type Change = (config: NotificationConfig) => NotificationConfig;
type Props = {
  config: NotificationConfig; saved: NotificationConfig; ready: Ready; tells: Ready; readOnly: boolean;
  /** Sending has not started; this person sees bookings. */
  off: boolean; desk: boolean; onChange: (change: Change) => void;
};

const setMessage = (id: MessageId, next: (setting: MessageSetting) => MessageSetting): Change => (config) =>
  ({ ...config, messages: { ...config.messages, [id]: next(config.messages[id]) } });

/** Every message: when it goes, on which app, and whether it goes at all. */
export function MessagesCard(props: Props) {
  const { config, ready, readOnly, off, onChange } = props;
  const [tab, setTab] = useState(MESSAGE_GROUPS[0].id);
  const [open, setOpen] = useState<MessageId | null>(null);
  const team = useStaffAccess().capabilities.manageTeam;
  const groups = MESSAGE_GROUPS.filter((item) => team || item.id !== "staff");
  const group = groups.find((item) => item.id === tab) ?? groups[0];
  const staff = group.id === "staff";
  const people = useQuery(api.notifications.staff.choices, staff ? {} : "skip");
  return (
    <section aria-labelledby="messages-heading" className="min-w-0 border-t border-border pt-5">
      <h3 id="messages-heading" className="text-lg font-semibold">Messages</h3>
      {off ? <p className="mt-1 text-sm text-muted-foreground">These start when you press Start.</p> : null}
      <SegmentedTabs id="messages" variant="pill" className="mt-3" label="Messages about" tabs={groups.map(({ id, label }) => ({ value: id, label }))} value={group.id} onValueChange={(next) => { setTab(next); setOpen(null); }} />
      {group.id === "stays" ? (
        <StayWeekRail
          config={config}
          openId={open}
          onSelect={(id) => {
            flushSync(() => setOpen(id));
            // Where the message is set up, for the eye and the keyboard.
            document.querySelector<HTMLElement>(`[aria-controls="message-${id}"]`)?.focus();
          }}
        />
      ) : null}
      <ul {...tabPanelProps("messages", group.id)} className="mt-2 grid min-w-0 grid-cols-[minmax(0,1fr)] max-sm:-mx-4 max-sm:px-4">
        {group.messages.map((id) => {
          const setting = config.messages[id], shown = open === id;
          const used = usedApps(staff ? staffPlan(config, id) : planOf(config, id), config.allowed, ready), apps = [...used.every, ...used.turn];
          return (
            <li key={id} className="border-b border-border last:border-b-0">
              <div className="flex min-w-0 items-center gap-2">
                <button type="button" aria-expanded={shown} aria-controls={`message-${id}`} onClick={() => setOpen(shown ? null : id)}
                  className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <ChevronRight aria-hidden className={`size-4 shrink-0 text-muted-foreground motion-reduce:transition-none ${shown ? "rotate-90" : ""}`} />
                  <span className="grid min-w-0 flex-1 gap-0.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] sm:items-center sm:gap-4">
                    <span className="break-words font-medium">{MESSAGE_NAMES[id]}</span>
                    <span className="break-words text-[13px] text-muted-foreground">{[whenWords(id, setting), staff ? peopleWords(id, setting, people, staffApps(staffPlan(config, id), config.allowed, ready)) : ""].filter(Boolean).join(" · ")}</span>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground sm:justify-end">
                      {apps.length ? apps.map((app) => <span key={app} className="flex items-center gap-1"><AppMark app={app} />{APP_NAMES[app]}</span>) : <span>No app</span>}
                    </span>
                  </span>
                </button>
                <Switch checked={setting.on} disabled={readOnly} aria-label={`Send ${MESSAGE_NAMES[id]}`} onCheckedChange={(on) => onChange(setMessage(id, (old) => ({ ...old, on })))} />
              </div>
              {!shown ? null : staff ? <StaffEditor id={id} config={config} ready={ready} tells={props.tells} people={people} readOnly={readOnly} onChange={(next) => onChange(setMessage(id, next))} />
                : <Editor id={id} {...props} />}
            </li>
          );
        })}
      </ul>
      {staff ? <StaffFailed /> : null}
    </section>
  );
}

function Editor({ id, config, saved, ready, tells, readOnly, desk, onChange }: Props & { id: MessageId }) {
  const setting = config.messages[id];
  const plan = planOf(config, id);
  const own = setting.plan !== undefined;
  const crowded = crowdedWords(config, id);
  // A time that was saved and now reads differently: whoever got it already is not told again.
  const edited = setting.times?.some((time) => saved.messages[id].times?.some((old) => old.id === time.id && !sameTime(old, time)));
  return (
    <div id={`message-${id}`} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 pb-5 pt-2 sm:pl-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-8">
      <fieldset disabled={readOnly} className="grid min-w-0 content-start grid-cols-[minmax(0,1fr)] gap-5">
        {isTimed(id) ? (
          <div className="grid min-w-0 gap-2">
            <Times id={id} times={setting.times ?? []} readOnly={readOnly} onChange={(times) => onChange(setMessage(id, (old) => ({ ...old, times: times as MessageSetting["times"] })))} />
            {crowded ? <p role="alert" className="text-sm font-medium" data-testid="crowded">{crowded}</p> : null}
            {edited ? <p className="text-sm text-muted-foreground">Guests who already got it don&apos;t get it again at the new time.</p> : null}
          </div>
        ) : null}
        <div className="grid min-w-0 gap-2">
          <h4 className="text-sm font-semibold">Which app first?</h4>
          <SegmentedTabs id={`order-${id}`} variant="pill" label={`App order for ${MESSAGE_NAMES[id]}`} tabs={[{ value: "usual", label: "Usual order" }, { value: "own", label: "Different for this message" }]} value={own ? "own" : "usual"}
            onValueChange={(next) => {
              if (readOnly || (next === "own") === own) return;
              onChange(setMessage(id, (old) => ({ ...old, plan: next === "own" ? structuredClone(config.usual[MESSAGE_KINDS[id].audience]) : undefined })));
            }} />
          {own ? <AppOrder label={`Apps for ${MESSAGE_NAMES[id]}`} plan={plan} allowed={config.allowed} ready={ready} onChange={(next) => onChange(setMessage(id, (old) => ({ ...old, plan: next })))} /> : null}
        </div>
      </fieldset>
      <MessagePreview id={id} setting={setting} plan={plan} config={config} ready={ready} tells={tells} desk={desk} />
    </div>
  );
}

function Times({ id, times, readOnly, onChange }: { id: MessageId; times: MessageTime[]; readOnly: boolean; onChange: (times: MessageTime[]) => void }) {
  const after = MESSAGE_KINDS[id].kind === "after";
  const patch = (index: number, change: Partial<MessageTime>) => onChange(times.map((time, i) => i === index ? { ...time, ...change } : time));
  return (
    <div className="grid min-w-0 gap-3">
      <h4 className="text-sm font-semibold">When</h4>
      {times.map((time, index) => {
        const nth = times.length > 1 ? ` ${index + 1}` : "";
        const max = time.unit === "day" ? MAX_DAYS : 72, min = time.unit === "day" && !after ? 0 : 1;
        const bad = !Number.isInteger(time.n) || time.n < min || time.n > max;
        return (
          // A time is known by its place: times are only added and removed at the end or by their own button.
          <div key={index} className="flex flex-wrap items-center gap-2">
            <NumberField aria-label={`How long${nth}`} className="w-20" aria-invalid={bad || undefined} value={Number.isNaN(time.n) ? "" : String(time.n)}
              onChange={(event) => patch(index, { n: event.target.value.trim() === "" ? NaN : Number(event.target.value) })} />
            <Select value={time.unit} disabled={readOnly} onValueChange={(unit) => patch(index, unit === "day" ? { unit: "day", at: time.at ?? "09:00" } : { unit: "hour", at: undefined })}>
              <SelectTrigger aria-label={`Days or hours${nth}`} className="min-h-11 w-28"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="day" className="pointer-coarse:min-h-11">days</SelectItem><SelectItem value="hour" className="pointer-coarse:min-h-11">hours</SelectItem></SelectContent>
            </Select>
            <span className="text-sm text-muted-foreground">{anchorWords(id)}{time.unit === "day" ? " at" : ""}</span>
            {time.unit === "day" ? <TimePicker label={`Time of day${nth}`} variant="compact" disabled={readOnly} value={time.at ?? ""} onValueChange={(at) => patch(index, { at })} /> : null}
            {times.length > 1 && !readOnly ? <Button type="button" variant="ghost" className="min-h-11" aria-label={`Remove time ${index + 1}`} onClick={() => onChange(times.filter((_, i) => i !== index))}>Remove</Button> : null}
            {bad ? <p role="alert" className="basis-full text-xs text-destructive">Choose {min} to {max} {time.unit === "day" ? "days" : "hours"}.</p> : null}
          </div>
        );
      })}
      {hasSameTimes(times) ? <p role="alert" className="text-sm text-destructive">Two times are the same. Change or remove one.</p> : null}
      {times.length < 3 && !readOnly ? (
        <Button type="button" variant="ghost" className="min-h-11 justify-self-start" onClick={() => onChange([...times, { n: after ? 3 : 1, unit: "day", at: "10:00" }])}>Add another time</Button>
      ) : null}
    </div>
  );
}
