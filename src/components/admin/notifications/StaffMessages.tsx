import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { MESSAGE_NAMES } from "convex/shared/notifications/names";
import type { Plan } from "convex/shared/notifications/rules";
import type { App, MessageId, MessageSetting, NotificationConfig } from "convex/shared/notifications/types";
import { useQuery } from "convex/react";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { TimePicker } from "@/components/ui/time-picker";
import { staffDateTime } from "@/shared/format/dates";
import { AppOrder } from "./AppOrder";
import { APP_NAMES, canBeReached, contactWords, planOf, resultWords, staffApps, staffReasonWords, type Ready, type StaffApps } from "./words";

export type Person = FunctionReturnType<typeof api.notifications.staff.choices>[number];

/** Messages that go only to the therapist they are about, so only therapists can be ticked. */
const THERAPIST_ONLY = new Set<MessageId>(["smoved", "tomorrow"]);

const isTicked = (person: Person, setting: MessageSetting) => person.refs.some((ref) => setting.people?.includes(ref));
/** Only people who can do something about it: therapists, those with Checkout, those who approve, the owners. */
const offered = (id: MessageId, people: readonly Person[]) => THERAPIST_ONLY.has(id) ? people.filter((person) => person.therapist)
  : id === "transfer" ? people.filter((person) => person.checkout) : id === "approval" ? people.filter((person) => person.approve) : id === "monthend" ? people.filter((person) => person.owner) : people;

/** "2 people", for the closed row: those who can be reached now. Empty while the people load. */
export function peopleWords(id: MessageId, setting: MessageSetting, people: readonly Person[] | undefined, apps: StaffApps) {
  if (!people) return "";
  const ticked = offered(id, people).filter((person) => isTicked(person, setting));
  const reached = ticked.filter((person) => canBeReached(person, apps)).length;
  if (!ticked.length) return "Nobody chosen";
  return reached === 0 ? "Nobody can be reached" : reached === 1 ? "1 person" : `${reached} people`;
}

/** Staff have no WhatsApp: their apps are LINE and email. */
export function staffPlan(config: NotificationConfig, id: MessageId): Plan<App> {
  const plan = planOf(config, id);
  return { ...plan, order: plan.order.filter((app) => app !== "whatsapp") };
}

/** One staff message opened: its time when it has one, who gets it, and on which app. */
export function StaffEditor({ id, config, ready, tells, people, readOnly, onChange }: {
  id: MessageId; config: NotificationConfig; ready: Ready; tells: Ready; people: readonly Person[] | undefined; readOnly: boolean;
  onChange: (next: (setting: MessageSetting) => MessageSetting) => void;
}) {
  const setting = config.messages[id], plan = staffPlan(config, id), time = setting.times?.[0];
  const list = people && offered(id, people), apps = staffApps(plan, config.allowed, ready);
  const tick = (person: Person, on: boolean) => onChange((old) => {
    const others = (old.people ?? []).filter((ref) => !person.refs.includes(ref));
    return { ...old, people: on ? [...others, person.ref] : others };
  });
  return (
    <div id={`message-${id}`} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 pb-5 pt-2 sm:pl-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-8">
      <div className="grid min-w-0 content-start grid-cols-[minmax(0,1fr)] gap-2">
        <h4 className="text-sm font-semibold">Who gets it</h4>
        {THERAPIST_ONLY.has(id) ? <p className="text-sm text-muted-foreground">Each goes only to the therapist concerned.</p> : null}
        {!list ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner label="Loading" />Loading people…</p>
          : !list.length ? <p className="text-sm text-muted-foreground">{THERAPIST_ONLY.has(id) ? "No therapists yet." : "Nobody on the team yet."}</p>
          : (
            <ul aria-label={`Who gets ${MESSAGE_NAMES[id]}`} className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
              {list.map((person) => (
                <li key={person.ref} className="flex min-h-11 min-w-0 items-center justify-between gap-3 border-b border-border last:border-b-0">
                  <span className="min-w-0 py-1">
                    <span className="block break-words text-sm font-medium">{person.name}</span>
                    <span className="block text-[13px] text-muted-foreground">{contactWords(person, apps)}</span>
                  </span>
                  <Switch checked={isTicked(person, setting)} disabled={readOnly} aria-label={`${MESSAGE_NAMES[id]} for ${person.name}`} onCheckedChange={(on) => tick(person, on)} />
                </li>
              ))}
            </ul>
          )}
        {id === "monthend" ? <p className="text-sm">Staff pay once the month has ended, and a partner payout run once it closed. No amounts.</p> : null}
        {id === "newb" ? <p className="text-sm">Your ‘New direct booking’ email still comes, unless an owner you choose here gets it.</p> : null}
      </div>
      <fieldset disabled={readOnly} className="grid min-w-0 content-start grid-cols-[minmax(0,1fr)] gap-5">
        {time ? (
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-sm font-semibold">The day before, at</h4>
            <TimePicker label="Time of day" variant="compact" disabled={readOnly} value={time.at ?? ""} onValueChange={(at) => onChange((old) => ({ ...old, times: [{ ...time, at }] }))} />
          </div>
        ) : null}
        <div className="grid min-w-0 gap-2">
          <h4 className="text-sm font-semibold">Which app first?</h4>
          {/* WhatsApp stays at the end of the saved order, unused: every order names every app. */}
          <AppOrder label={`Apps for ${MESSAGE_NAMES[id]}`} plan={plan} allowed={config.allowed} ready={ready}
            onChange={(next) => onChange((old) => ({ ...old, plan: { ...next, order: [...next.order, "whatsapp"] } }))} />
          <p role="status" className="text-sm" data-testid="result-line">{setting.on ? resultWords(plan, { ...config, ownFirst: false }, ready, tells) : "This message is off, so it does not go out."}</p>
        </div>
      </fieldset>
    </div>
  );
}

/** Staff messages of the last two weeks that didn't arrive. Nothing shows until there is one. */
export function StaffFailed() {
  const rows = useQuery(api.notifications.staff.failed, {});
  if (!rows?.length) return null;
  return (
    <section aria-label="These staff messages didn't arrive" className="mt-4 grid min-w-0 gap-2 border-t border-border pt-4">
      <h4 className="text-[15px] font-semibold">These staff messages didn&apos;t arrive</h4>
      <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
        {rows.map((row) => (
          <li key={row.id} className="min-w-0 rounded-md border border-border p-3 text-sm [overflow-wrap:anywhere]">
            <p className="font-medium">{row.name ?? "Someone who has left"}</p>
            <p className="text-muted-foreground">{MESSAGE_NAMES[row.message]} · {staffDateTime(row.at)}{row.state === "unsure" ? " · may have arrived" : ""}</p>
            {row.tries.map((item, index) => item.code ? <p key={index} className="text-muted-foreground">{APP_NAMES[item.app]}: {staffReasonWords(item.code)}</p> : null)}
          </li>
        ))}
      </ul>
    </section>
  );
}
