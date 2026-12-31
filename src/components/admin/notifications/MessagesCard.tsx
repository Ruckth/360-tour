import { api } from "convex/_generated/api";
import type { MessageLanguage } from "convex/shared/guestProfileOptions";
import { MESSAGE_NAMES } from "convex/shared/notifications/names";
import type { MessageTime } from "convex/shared/notifications/rules";
import { MAX_DAYS, MESSAGE_KINDS, type MessageId, type MessageSetting, type NotificationConfig } from "convex/shared/notifications/types";
import { useAction, useQuery } from "convex/react";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { NumberField } from "@/components/admin/marketing/MarketingBits";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { TimePicker } from "@/components/ui/time-picker";
import { errorText } from "@/shared/format/errors";
import { AppMark, AppOrder } from "./AppOrder";
import { peopleWords, StaffEditor, StaffFailed, staffPlan } from "./StaffMessages";
import { anchorWords, APP_NAMES, crowdedWords, hasSameTimes, isTimed, LANGUAGES, MESSAGE_GROUPS, planOf, resultWords, sameTime, staffApps, usedApps, whenWords, type Ready } from "./words";

/** Every message but the staff ones can be read and tried. */
type Testable = Exclude<MessageId, "newb" | "help" | "transfer" | "approval" | "smoved" | "tomorrow" | "monthend" | "paysent">;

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
    <Card className="min-w-0 p-4 sm:p-5 lg:p-6">
      <h3 className="text-lg font-semibold">Messages</h3>
      {off ? <p className="mt-1 text-sm text-muted-foreground">These start when you press Start.</p> : null}
      <SegmentedTabs id="messages" variant="pill" className="mt-3" label="Messages about" tabs={groups.map(({ id, label }) => ({ value: id, label }))} value={group.id} onValueChange={(next) => { setTab(next); setOpen(null); }} />
      <ul {...tabPanelProps("messages", group.id)} className="mt-2 grid min-w-0 grid-cols-[minmax(0,1fr)]">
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
    </Card>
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
          <p role="status" className="text-sm" data-testid="result-line">{setting.on ? resultWords(plan, config, ready, tells) : "This message is off, so it does not go out."}</p>
        </div>
      </fieldset>
      <MessageText id={id} language={config.language} desk={desk} whatsapp={plan.use.whatsapp !== "never" && config.allowed.whatsapp && ready.whatsapp} />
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
        <Button type="button" variant="outline" className="min-h-11 justify-self-start" onClick={() => onChange([...times, { n: after ? 3 : 1, unit: "day", at: "10:00" }])}>Add another time</Button>
      ) : null}
    </div>
  );
}

/** The words a guest reads, with an invented guest, and a test to yourself. */
function MessageText({ id, language, desk, whatsapp }: { id: MessageId; language: NotificationConfig["language"]; desk: boolean; whatsapp: boolean }) {
  const [locale, setLocale] = useState<MessageLanguage>("en");
  const shown = language === "en" ? "en" : locale;
  const content = useQuery(api.notifications.admin.preview, { message: id as Testable, locale: shown });
  return (
    <div className="grid min-w-0 content-start gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">What the guest reads</h4>
        {language === "en" ? <span className="text-sm text-muted-foreground">Always in English</span> : (
          <Select value={locale} onValueChange={(next) => setLocale(next as MessageLanguage)}>
            <SelectTrigger aria-label="Preview language" className="min-h-11 w-40"><SelectValue /></SelectTrigger>
            <SelectContent>{LANGUAGES.map(([value, name]) => <SelectItem key={value} value={value} className="pointer-coarse:min-h-11">{name}</SelectItem>)}</SelectContent>
          </Select>
        )}
      </div>
      {whatsapp ? <p className="text-sm text-muted-foreground">This is the email. The WhatsApp text is further down, under WhatsApp.</p> : null}
      {content === undefined ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner label="Loading" />Loading the message…</p>
        : content === null ? <p className="text-sm text-muted-foreground">Add a villa and a service first to see this message.</p>
        : (
          <div lang={shown === "zh-CN" ? "zh-Hans" : shown} data-testid="message-preview" className="grid min-w-0 gap-2 rounded-lg border border-border bg-muted/40 p-4 text-sm [overflow-wrap:anywhere]">
            <p className="font-semibold">{content.subject}</p>
            {content.blocks.map((block, index) => block.type === "text" ? <p key={index} className={block.muted ? "text-muted-foreground" : undefined}>{block.text}</p>
              : block.type === "button" ? <p key={index} className="justify-self-start rounded-md border border-border bg-card px-3 py-1.5 font-medium">{block.label}</p>
              : (
                <dl key={index} className="grid gap-1">
                  {[...block.rows, ...(block.total ? [block.total] : [])].map(([name, value], row) => (
                    <div key={row} className="flex flex-wrap justify-between gap-x-3"><dt className="text-muted-foreground">{name}</dt><dd>{value}</dd></div>
                  ))}
                </dl>
              ))}
          </div>
        )}
      {desk ? <SendTest message={id as Testable} locale={shown} /> : <p className="text-sm text-muted-foreground">You can&apos;t see bookings here.</p>}
    </div>
  );
}

function SendTest({ message, locale }: { message: Testable; locale: MessageLanguage }) {
  const send = useAction(api.notifications.admin.sendTest);
  const { email } = useStaffAccess();
  const [state, setState] = useState<{ busy: boolean; said: string; failed: boolean }>({ busy: false, said: "", failed: false });
  async function test() {
    setState({ busy: true, said: "", failed: false });
    try {
      const result = await send({ message, locale });
      setState({ busy: false, failed: !result.ok, said: result.ok ? `Sent to ${email}.` : result.code === "not_set_up" ? "Email is not set up yet, so nothing was sent." : "The test was not sent. Try again in a minute." });
    } catch (error) {
      setState({ busy: false, failed: true, said: errorText(error, "The test was not sent. Try again in a minute.") });
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" className="min-h-11" disabled={state.busy} onClick={() => void test()}>
        {state.busy ? <Spinner label="Sending" /> : null}Send me a test
      </Button>
      <p role={state.failed ? "alert" : "status"} className={`text-sm break-words ${state.failed ? "text-destructive" : "text-muted-foreground"}`}>{state.said}</p>
    </div>
  );
}
