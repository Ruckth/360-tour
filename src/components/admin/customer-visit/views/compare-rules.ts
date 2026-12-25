/**
 * The rules of the compare views, apart from any screen: which photos may be put side by side, what a
 * line staff placed measures, what changed between two sets of answers, and what came back over visits.
 * Words describe what is in the picture or on file; none of them says what it means.
 */
import { sortSpots, zoneName, type BodyMark, type BodySide } from "convex/shared/bodyMap";
import { DAY_MS, resortTodayIso } from "convex/shared/time";

const ANGLE_ORDER = ["front", "back", "left", "right", "close"] as const;
export type PhotoAngle = (typeof ANGLE_ORDER)[number];

type Photo = { id: string; kind: string; contentType: string; angle: PhotoAngle | null; takenAt: number; area: string; marks: readonly unknown[]; originalId: string | null };

const picture = (file: Photo) => file.kind === "photo" && file.contentType.startsWith("image/");

/**
 * Photos that may be compared: with a known angle, newest first. A drawn-on copy is left out while its
 * original is there; a chosen copy stands in its original's place.
 */
export function comparablePhotos<T extends Photo>(files: readonly T[], chosen: readonly string[] = []): T[] {
  const photos = files.filter((file) => picture(file) && file.angle);
  const here = new Set(photos.map((file) => file.id));
  const picked = photos.filter((file) => chosen.includes(file.id) && file.originalId && here.has(file.originalId));
  const replaced = new Set(picked.map((file) => file.originalId));
  return photos
    .filter((file) => picked.includes(file) || !replaced.has(file.id) && !(file.originalId && here.has(file.originalId)))
    .sort((a, b) => b.takenAt - a.takenAt);
}

/** Only photos of one activity and one angle are compared. */
export const groupKey = (photo: { area: string; angle: PhotoAngle | null }) => `${photo.area}|${photo.angle}`;
export function photoGroups<T extends Photo>(photos: readonly T[]) {
  const keys = [...new Set(photos.map(groupKey))];
  return keys.map((key) => {
    const list = photos.filter((photo) => groupKey(photo) === key);
    return { key, area: list[0].area, angle: list[0].angle!, photos: list };
  }).sort((a, b) => a.area.localeCompare(b.area) || ANGLE_ORDER.indexOf(a.angle) - ANGLE_ORDER.indexOf(b.angle));
}

/** Whether two pictures (width over height) can lie on one spot. */
export const shapesFit = (a: number, b: number) => Math.abs(a / b - 1) < 0.05;


/**
 * Two photos of one angle, the older first. `picked` holds what was chosen: with both, those; with one,
 * it and the newest (or, if it is the newest, the one before). Null while there is only one.
 */
export function photoPair<T extends Photo>(ofAngle: readonly T[], picked: readonly (string | null | undefined)[] = []): [T, T] | null {
  if (ofAngle.length < 2) return null;
  const list = [...ofAngle].sort((a, b) => b.takenAt - a.takenAt);
  const chosen = picked.map((id) => list.find((photo) => photo.id === id)).filter((photo): photo is T => !!photo);
  const first = chosen[0] ?? list[0];
  const second = chosen.find((photo) => photo !== first) ?? list.find((photo) => photo !== first)!;
  return first.takenAt <= second.takenAt ? [first, second] : [second, first];
}

/** By the resort's calendar: late one evening and early the next morning are a day apart. */
export function apart(olderAt: number, newerAt: number): string {
  const days = Math.abs(Date.parse(resortTodayIso(newerAt)) - Date.parse(resortTodayIso(olderAt))) / DAY_MS;
  if (days === 0) return "Same day";
  if (days < 14) return `${days} ${days === 1 ? "day" : "days"} apart`;
  if (days < 60) return `${Math.round(days / 7)} weeks apart`;
  return `${Math.round(days / 30.4)} months apart`;
}

export type Spot = { x: number; y: number };
export type Line = readonly [Spot, Spot];

/** How far a line is from level, in degrees, and which end of the picture is higher. `ratio` is width over height. */
export function tilt([a, b]: Line, ratio: number): { degrees: number; higher: "left" | "right" | null } {
  const [left, right] = a.x <= b.x ? [a, b] : [b, a];
  const rise = left.y - right.y;
  const degrees = Math.round(Math.abs(Math.atan2(rise, (right.x - left.x) * ratio)) * 1800 / Math.PI) / 10;
  return { degrees, higher: degrees === 0 ? null : rise > 0 ? "right" : "left" };
}

export function tiltWords(line: Line, ratio: number): string {
  const { degrees, higher } = tilt(line, ratio);
  return higher ? `${degrees}° from level, higher on the ${higher} of the picture` : "Level in the picture";
}

/** The two dates of one line beside each other; only the difference in degrees, never better or worse. */
export function tiltChange(older: { line: Line; ratio: number }, newer: { line: Line; ratio: number }): string {
  const a = tilt(older.line, older.ratio), b = tilt(newer.line, newer.ratio);
  const difference = Math.round((b.degrees - a.degrees) * 10) / 10;
  if (a.higher && b.higher && a.higher !== b.higher) return `Now higher on the ${b.higher}, before on the ${a.higher}`;
  return difference === 0 ? "The same tilt on both" : `${Math.abs(difference)}° ${difference < 0 ? "less" : "more"} tilt than before`;
}

type AnswerSet = { questions: readonly { key: string; label: string; type: string }[]; answers: Record<string, string | number | boolean>; hidden: readonly string[] };
export type AnswerRow = { key: string; label: string; before: string; after: string; state: "changed" | "same" | "new" | "unknown" };

const HIDDEN = "Not shown";
/** A set of which this person may read nothing still has its place and its date. */
export const NOT_SHOWN = "Not shown to you";
export const closedSet = (set: Pick<AnswerSet, "answers">) => !Object.keys(set.answers).length;
const said = (set: AnswerSet | undefined, key: string) => {
  if (!set) return "–";
  if (closedSet(set)) return NOT_SHOWN;
  const value = set.answers[key];
  if (value !== undefined) return typeof value === "boolean" ? value ? "Yes" : "No" : String(value);
  return set.hidden.includes(key) ? HIDDEN : "Not asked";
};

/** Question by question. A change is said only where both sides can be read; "new" where the older set never asked. */
export function answerRows(older: AnswerSet | undefined, newer: AnswerSet): AnswerRow[] {
  const questions = [...newer.questions, ...(older?.questions.filter((question) => !newer.questions.some((item) => item.key === question.key)) ?? [])]
    .filter((question) => question.type !== "info" && question.type !== "signature");
  return questions.map(({ key, label }) => {
    const before = said(older, key), after = said(newer, key);
    const known = older?.answers[key] !== undefined && newer.answers[key] !== undefined;
    const added = !!older && !closedSet(older) && !older.questions.some((question) => question.key === key);
    return { key, label, before, after, state: added ? "new" : known ? before === after ? "same" : "changed" : "unknown" };
  });
}

type MapSpot = { side: BodySide; zone: string; mark: BodyMark };
type MapVisit = { date: string; map?: { mapped?: boolean; spots: readonly MapSpot[] } };

const spotName = (spot: { side: BodySide; zone: string }) => zoneName(spot.side, spot.zone);
/** A visit whose map somebody filled in; one with only a pressure or scent on file has none. */
export const hasMap = <T extends MapVisit>(visit: T): visit is T & { map: NonNullable<T["map"]> } => !!visit.map && visit.map.mapped !== false;

/** What is marked on the newer map and not on the older, and the reverse, per kind of mark, in words. */
export function mapChanges(older: readonly MapSpot[], newer: readonly MapSpot[]): string[] {
  return (["focus", "avoid"] as const).flatMap((mark) => {
    const only = (list: readonly MapSpot[], other: readonly MapSpot[]) => sortSpots(list.filter((spot) => spot.mark === mark
      && !other.some((item) => item.mark === mark && item.side === spot.side && item.zone === spot.zone))).map(spotName).join("; ");
    const word = mark === "focus" ? "Focus" : "Avoid";
    const added = only(newer, older), gone = only(older, newer);
    return [...added ? [`${word} added: ${added}`] : [], ...gone ? [`${word} no longer marked: ${gone}`] : []];
  });
}

/** How many of the visits with a body map marked each place, most often first. */
export function markedMost(visits: readonly MapVisit[], mark: "focus" | "avoid") {
  const mapped = visits.filter(hasMap);
  const counts = new Map<string, number>();
  for (const visit of mapped) {
    for (const name of new Set(visit.map.spots.filter((spot) => spot.mark === mark).map(spotName))) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return { of: mapped.length, places: [...counts].map(([name, times]) => ({ name, times })).sort((a, b) => b.times - a.times || a.name.localeCompare(b.name)) };
}

/** Days with something recorded per month (`YYYY-MM`, oldest first) for each kind of visit. */
export function visitMonths(visits: readonly { date: string; what: string }[]) {
  const months = [...new Set(visits.map((visit) => visit.date.slice(0, 7)))].sort().slice(-12);
  const kinds = [...new Set(visits.map((visit) => visit.what))];
  return {
    months,
    rows: kinds.map((what) => ({ what, counts: months.map((month) => new Set(visits.filter((visit) => visit.what === what && visit.date.startsWith(month)).map((visit) => visit.date)).size) }))
      .filter((row) => row.counts.some(Boolean)),
  };
}

/** The first view: what this person used last on this device, else Settings, else the usual one. */
export const firstView = <T extends string>(views: readonly T[], used: string | null, setting: string | undefined): T =>
  views.find((view) => view === used) ?? views.find((view) => view === setting) ?? views[0];
