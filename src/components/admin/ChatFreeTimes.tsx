import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { oneMoreTime, TIMES_OFFERED } from "convex/shared/offeredTimes";
import { MAX_TOGETHER } from "convex/shared/places";
import { resortTime24, resortTodayIso } from "convex/shared/time";
import { useMemo, useState } from "react";
import { TONES } from "@/components/admin/status-tones";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { formatOptionPrice, hasDurations, priceFrom, serviceOption, serviceOptions } from "@/lib/service-options";
import { groupServices, SEARCH_FROM } from "@/lib/service-picker";
import { useNow } from "@/lib/staff-bookings";
import { staffCalendarHref } from "@/lib/staff-links";
import { cn } from "@/lib/utils";
import Link from "@/platform/link";
import { formatDate } from "@/shared/format/dates";
import { formatMoney } from "@/shared/format";
import { Choice, Lines } from "./in-hand/Choice";
import { readLastLengths } from "./in-hand/last-massage";
import { keepOffer, readOffer } from "./chat-offers";

type Offer = NonNullable<FunctionReturnType<typeof api.services.chatTimes.offer>>;
const people = (count: number) => count > 1 ? `${count} people` : "1 person";
const dayOf = (start: number) => resortTodayIso(start);
const shortDay = (date: string) => formatDate(date, { style: "short", weekday: true });

/** Three free times for a guest who asks in a chat, in their language. They go into the reply box; staff send them. Opened again, the times sent are there to book. */
export default function ChatFreeTimes({ sessionId, onClose, onWords }: {
  sessionId: Id<"conversations">;
  onClose: () => void;
  /** False: they don't fit beside what is typed there. */
  onWords: (words: string) => boolean;
}) {
  const services = useQuery(api.services.admin.listServices, {});
  const [sent] = useState(() => readOffer(sessionId));
  const [asked, setAsked] = useState<Ask>(() => { const today = resortTodayIso(); return sent ? { ...sent, from: sent.from < today ? today : sent.from } : { people: 1, from: today }; });
  const [starts, setStarts] = useState(sent?.starts);
  const [after, setAfter] = useState<number>(), [over, setOver] = useState<number[]>([]), [tooLong, setTooLong] = useState(false), now = useNow();
  const active = useMemo(() => (services ?? []).filter((one) => one.status === "active" && one.staffIds.length), [services]);
  const service = active.find((one) => one._id === asked.serviceId), option = service && serviceOption(service, asked.durationMin);
  const question = service && option ? { serviceId: service._id, durationMin: option.durationMin, people: asked.people, from: asked.from } : null;
  const offer = useQuery(api.services.chatTimes.offer, question ? { sessionId, ...question, ...(starts ? { starts } : { after }) } : "skip");
  // While another time is looked up the lines stay; another massage or day is another answer.
  const key = JSON.stringify([question, after]), [seen, setSeen] = useState<{ key: string; offer: Offer }>();
  if (offer && (seen?.key !== key || seen.offer !== offer)) setSeen({ key, offer });
  const shown = seen?.key === key ? seen.offer : undefined;
  // The lines are what staff chose, also before its answer is there.
  const lines = starts ?? shown?.starts ?? [], days = useMemo(() => (shown?.days ?? []).map((day) => ({ ...day, starts: day.starts.filter((start) => start > now) })).filter((day) => day.starts.length), [shown, now]);
  const choose = (next: number[] | undefined) => { setStarts(next); setOver([]); setTooLong(false); };
  const change = (next: Partial<Ask>) => { setAsked((before) => ({ ...before, ...next })); choose(undefined); };
  /** Leaves out the times that are over. With none left, three new ones are looked up. */
  const passed = (at: number) => {
    const left = lines.filter((start) => start > at);
    if (left.length === lines.length) return false;
    setOver(lines.filter((start) => start <= at));
    setStarts(left.length ? left : undefined);
    if (!left.length) setAfter(at);
    return true;
  };
  if (lines.some((start) => start <= now)) passed(now);

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Send free times</DialogTitle>
          <DialogDescription>{language(shown)}</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-3">
          <Asked asked={asked} service={service} services={active} loading={services === undefined} onChange={change} />
          {!question ? null : !shown ? <p role="status" className="flex min-h-11 items-center gap-2 text-sm text-muted-foreground"><Spinner aria-hidden />Looking for free times…</p>
            : shown.problem ? <p role="alert" className="text-sm">{shown.problem}</p>
              : lines.length ? <Times starts={lines} gone={shown.gone} days={days} now={now} question={question} sessionId={sessionId} onChange={choose} />
                : <p role="status" className="text-sm">No free place in the week from {shortDay(asked.from)}. Choose another day.</p>}
          {over.length ? <p role="status" className="text-sm text-muted-foreground">{over.map(resortTime24).join(", ")} {over.length > 1 ? "are" : "is"} over.</p> : null}
          {tooLong ? <p role="alert" className="text-sm">The times don’t fit in the reply box with what you typed. Shorten that first.</p> : null}
        </div>
        <DialogFooter>
          <Button
            type="button" disabled={!offer?.text}
            onClick={() => {
              // The page's clock is a minute slow at most, or longer after the computer slept.
              if (!offer?.text || !question || passed(Date.now())) return;
              keepOffer(sessionId, { ...question, starts: lines.filter((start) => !offer.gone.includes(start)) });
              setTooLong(!onWords(offer.text));
            }}
          >
            Put in the reply box
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type Ask = { serviceId?: Id<"services">; durationMin?: number; people: number; from: string };

const names = new Intl.DisplayNames(["en"], { type: "language" });
const language = (offer: Offer | undefined) => !offer ? "Free right now. Nothing is held."
  : offer.locale ? `In ${names.of(offer.locale)}. Nothing is held.` : "In English: no other language was noticed. Nothing is held.";

/** The massage, its length, for how many and from which day: plain words with an arrow. */
function Asked({ asked, service, services, loading, onChange }: { asked: Ask; service: Doc<"services"> | undefined; services: readonly Doc<"services">[]; loading: boolean; onChange: (next: Partial<Ask>) => void }) {
  const [open, setOpen] = useState<"massage" | "length" | "people" | null>(asked.serviceId ? null : "massage"), today = resortTodayIso();
  const opens = (name: NonNullable<typeof open>) => ({ open: open === name, onOpenChange: (next: boolean) => setOpen(next ? name : null) });
  const choose = (next: Partial<Ask>) => { onChange(next); setOpen(null); };
  return (
    <div className="-mx-2 flex flex-wrap items-center gap-1">
      <Choice label="Massage" value={service?.name ?? "Choose a massage"} disabled={loading} {...opens("massage")} open={!loading && open === "massage"}>
        <Lines
          label="Massage" searchable={services.length >= SEARCH_FROM} value={asked.serviceId} empty="No massage is on sale."
          lines={groupServices(services).flatMap(([group, items]) => items.map((one) => ({ value: one._id, label: one.name, group: services.length >= SEARCH_FROM ? group : undefined, note: priceFrom(one, (amount) => formatMoney(amount, one.currency)) })))}
          onChoose={(id) => choose({ serviceId: id as Id<"services">, durationMin: readLastLengths()[id] ?? asked.durationMin })}
        />
      </Choice>
      {service && hasDurations(service) ? (
        <Choice label="Length" value={`${serviceOption(service, asked.durationMin).durationMin} min`} {...opens("length")}>
          <Lines
            label="Length" value={String(serviceOption(service, asked.durationMin).durationMin)}
            lines={serviceOptions(service).map((one) => ({ value: String(one.durationMin), label: `${one.durationMin} min`, note: formatOptionPrice(one, (amount) => formatMoney(amount, service.currency)) }))}
            onChoose={(minutes) => choose({ durationMin: Number(minutes) })}
          />
        </Choice>
      ) : null}
      <Choice label="People" value={people(asked.people)} quiet={asked.people === 1} {...opens("people")}>
        <Lines label="People" value={String(asked.people)} lines={Array.from({ length: MAX_TOGETHER }, (_, i) => ({ value: String(i + 1), label: people(i + 1) }))} onChoose={(count) => choose({ people: Number(count) })} />
      </Choice>
      <DatePicker variant="ghost" size="sm" aria-label="From day" triggerLabel={asked.from === today ? "From today" : `From ${shortDay(asked.from)}`} min={today} value={asked.from < today ? today : asked.from} onValueChange={(from) => { if (from) onChange({ from }); }} className="min-h-9 px-2 pointer-coarse:min-h-11" />
    </div>
  );
}

/** The times, each to change or to book. */
function Times({ starts, gone, days, now, question, sessionId, onChange }: { starts: readonly number[]; gone: readonly number[]; days: Offer["days"]; now: number; question: { serviceId: Id<"services">; durationMin: number; people: number }; sessionId: Id<"conversations">; onChange: (starts: number[]) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const replace = (from: number, to: number) => { onChange(starts.map((start) => start === from ? to : start).sort((a, b) => a - b)); setOpen(null); };
  const more = starts.length < TIMES_OFFERED ? oneMoreTime(days.flatMap((day) => day.starts), starts, now) : undefined;
  return (
    <ul aria-label="Free times" className="grid min-w-0 divide-y divide-border">
      {starts.map((start, i) => {
        const date = dayOf(start), others = new Set(starts.filter((one) => one !== start)), day = days.find((one) => one.date === date);
        const free = day?.starts.filter((one) => !others.has(one)) ?? [];
        return (
          // A line is known by its place: another time takes the same line.
          <li key={i} className="py-1">
            <div className="-mx-2 flex min-w-0 flex-wrap items-center gap-1">
              <Choice label={`Day ${i + 1}`} value={shortDay(date)} open={open === `day${i}`} onOpenChange={(next) => setOpen(next ? `day${i}` : null)}>
                <Lines
                  label="Day" value={date}
                  lines={days.map((one) => ({ value: one.date, label: shortDay(one.date), note: `${one.starts.length} free` }))}
                  // The closest to the same hour there.
                  onChoose={(next) => { const at = closest(days.find((one) => one.date === next)!.starts.filter((one) => !others.has(one)), start + (Date.parse(next) - Date.parse(date))); if (at !== undefined) replace(start, at); }}
                />
              </Choice>
              <Choice label={`Time ${i + 1}`} value={resortTime24(start)} open={open === `time${i}`} onOpenChange={(next) => setOpen(next ? `time${i}` : null)}>
                <Lines label="Time" value={String(start)} lines={free.map((one) => ({ value: String(one), label: resortTime24(one) }))} onChoose={(next) => replace(start, Number(next))} empty="Nothing free that day." />
              </Choice>
              {gone.includes(start) ? <span className={cn("text-sm font-medium", TONES.warning.text)}>Taken now</span> : null}
              <Link
                href={staffCalendarHref({ date, bookAt: resortTime24(start), asked: { serviceId: question.serviceId, minutes: question.durationMin, people: question.people, chat: sessionId } })}
                aria-label={`Book ${shortDay(date)}, ${resortTime24(start)}`}
                className="ms-auto inline-flex min-h-9 items-center rounded-lg px-2 text-sm font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
              >
                Book
              </Link>
            </div>
          </li>
        );
      })}
      {more !== undefined ? <li className="py-1"><Button type="button" variant="ghost" size="sm" className="-ms-2 min-h-9 px-2 pointer-coarse:min-h-11" onClick={() => onChange([...starts, more].sort((a, b) => a - b))}>Add a time</Button></li>
        : starts.length < TIMES_OFFERED ? <li className="py-2 text-sm text-muted-foreground">No other free time that week.</li> : null}
    </ul>
  );
}

const closest = (starts: readonly number[], to: number) => starts.reduce<number | undefined>((best, one) => best === undefined || Math.abs(one - to) < Math.abs(best - to) ? one : best, undefined);
