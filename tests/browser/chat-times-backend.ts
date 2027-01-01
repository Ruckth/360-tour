import type { Doc, Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { FREE_TIMES_COPY } from "convex/services/private/freeTimesCopy";
import { addDaysIso, stayDate } from "convex/shared/dates";
import { MESSAGE_LANGUAGES, type MessageLanguage } from "convex/shared/guestProfileOptions";
import { offeredTimes } from "convex/shared/offeredTimes";
import { freeStretches, openRanges, startsIn } from "convex/shared/places";
import type { Range } from "convex/shared/schedule";
import { resortDateTime, resortTime24, resortTodayIso } from "convex/shared/time";

/*
 * What chatTimes.offer answers on the Chats fixture: the real rules (convex/shared/offeredTimes and places) over a spa with two
 * therapists. `?locale=th` is the language the guest writes, `?fullSpa` a week without a free place, `?manyMassages` a list with a
 * search. `window.chatTimes.take(start)`: both are booked from then on for an hour.
 */
const params = new URLSearchParams(location.search), MIN = 60_000;
const locale = MESSAGE_LANGUAGES.find((one): one is MessageLanguage => one === params.get("locale"));
const TEAM = ["Nok", "Ploy"].map((name, i) => ({ id: `fxstaff00000${i + 1}` as Id<"staff">, name }));
const service = (n: number, name: string, category: string, price: number, minutes: number[] = [60]) => ({
  _id: `fxsvc00000${n}` as Id<"services">, _creationTime: 0, slug: `svc-${n}`, name, category, description: "", durationMin: minutes[0], bufferMin: 15, price, currency: "THB",
  ...(minutes.length > 1 ? { options: minutes.map((durationMin, i) => ({ durationMin, price: price + i * 50_000 })) } : {}), staffIds: TEAM.map((one) => one.id), status: "active" as const, createdAt: 0, updatedAt: 0,
}) as Doc<"services">;
const services = [
  service(1, "Thai massage", "Massage", 120_000, [60, 90, 120]), service(2, "Aroma oil massage 90", "Massage", 180_000, [90]), service(3, "Hot stone", "Body", 150_000),
  ...(params.has("manyMassages") ? ["Foot spa", "Head and shoulders", "Herbal compress with warm oil, a long name", "Body scrub", "Deep tissue", "Mother-to-be massage", "Facial", "Four hands"].map((name, i) => service(i + 4, name, i % 2 ? "Body" : "Massage", 90_000 + i * 10_000)) : []),
];

const taken: Range[] = [];
declare global { interface Window { chatTimes: { take: (start: number) => void } } }

type Offer = FunctionReturnType<typeof api.services.chatTimes.offer>;
export function chatTimesBackend(changed: () => void) {
  window.chatTimes = { take: (start) => { taken.push([start, start + 60 * MIN]); taken.sort(([a], [b]) => a - b); changed(); } };
  let answers = new Map<string, Offer>(), at = 0;
  return {
    "services/admin:listServices": () => services,
    "services/chatTimes:offer": (args: { serviceId: string; durationMin: number; people: number; from: string; starts?: number[]; after?: number }): Offer => {
      // The same object until something changes, as the real client.
      const now = Math.max(Date.now(), args.after ?? 0), key = JSON.stringify(args);
      if (at !== taken.length) { answers = new Map(); at = taken.length; }
      if (!answers.has(key)) answers.set(key, offer(args, now));
      return answers.get(key)!;
    },
  };
}

function offer({ serviceId, durationMin, people, from, starts }: { serviceId: string; durationMin: number; people: number; from: string; starts?: number[] }, now: number): Offer {
  const one = services.find((each) => each._id === serviceId)!, person = { occupyMs: (durationMin + one.bufferMin) * MIN, can: TEAM.map((each) => each.id) }, persons = Array.from({ length: people }, () => person);
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = addDaysIso(from, i), day: Range = [resortDateTime(date, "09:00"), resortDateTime(date, "20:00")];
    const therapists = TEAM.map((each) => ({ ...each, massages: 0, free: params.has("fullSpa") || people > TEAM.length ? [] : freeStretches(taken, day) }));
    const open = openRanges(persons, therapists, Array.from({ length: 44 }, (_, quarter) => day[0] + quarter * 15 * MIN).filter((start) => start >= now));
    return { date, therapists: therapists.map((each) => ({ ...each, open: open.get(each.id) ?? [] })) };
  });
  const free = days.map(({ date, therapists }) => ({ date, starts: startsIn(therapists.flatMap((each) => each.open), now) })).filter((day) => day.starts.length);
  const open = new Set(free.flatMap((day) => day.starts)), chosen = starts ?? offeredTimes(days, persons, { rule: "soonest", shortestMs: 75 * MIN }, now), there = chosen.filter((start) => open.has(start));
  return { locale: locale ?? null, problem: null, days: free, starts: chosen, gone: chosen.filter((start) => !open.has(start)), text: there.length ? words(one, durationMin, people, there) : null };
}

/** As convex/services/private/freeTimes.ts writes it; its own test has every language. */
function words(one: Doc<"services">, durationMin: number, people: number, starts: readonly number[]) {
  const copy = FREE_TIMES_COPY[locale ?? "en"], fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, key: string) => values[key]);
  const price = one.options?.find((option) => option.durationMin === durationMin)?.price ?? one.price;
  return fill(people > 1 ? copy.more : copy.one, {
    massage: one.name.includes(String(durationMin)) ? one.name : fill(copy.massage, { name: one.name, minutes: String(durationMin) }), count: String(people), price: `฿${(price * people / 100).toLocaleString("en-US")}`,
    times: starts.map((start) => `• ${stayDate(resortTodayIso(start), locale ?? "en")} · ${resortTime24(start)}`).join("\n"),
  });
}
