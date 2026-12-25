import { SCAN_METRICS } from "convex/shared/healthResults";

/**
 * Picks the numbers of a body scan out of the words read from a photo of the printout. It never
 * guesses, and leaving a number out is always better than a wrong one. A number is taken only when
 * its line has that one number after the name, in the box's own unit, read surely and within the
 * box's limits. A line with anything unreadable that holds a digit, or about a goal, a target or a
 * change, is not used at all. A limb counts only under a muscle title. Everything else is "not read",
 * for staff to type from the paper. Pure.
 */

export type Box = { x0: number; y0: number; x1: number; y1: number };
export type Word = { text: string; confidence: number; bbox: Box };
export type ScanRead = { found: Record<string, { value: number; box: Box }>; unread: string[] };

const NAMES: Record<string, RegExp> = {
  weight: /^(?:body )?weight\b/,
  fat: /^(?:percent body fat|body fat percent(?:age)?|body fat|pbf|fat percent(?:age)?)\b(?! mass)/,
  muscle: /^(?:skeletal muscle(?: mass)?|muscle mass|smm)\b/,
  visc: /^visceral fat(?: level| rating)?\b/,
  ra: /^right arm\b/, la: /^left arm\b/, tr: /^trunk\b/, rl: /^right leg\b/, ll: /^left leg\b/,
};
const LIMBS = ["ra", "la", "tr", "rl", "ll"];
const SURE = 70;
/** What may stand just before a name: nothing, a number, a mark or a unit. */
const BEFORE = /^(?:[^a-z]*|kg|%)$/i;
const OTHER_NUMBERS = /\b(?:goal|target|change|control|previous|ideal)\b/;
const plain = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
const NUMBER = /^(\d{1,3}(?:\.\d{1,2})?)(kg|%)?$/i;
/** A token with a digit that is understood: a number, a signed change, or part of a printed range. */
const READABLE = /^[([]?[+-]?\d{1,4}(?:\.\d{1,2})?(?:[~–-]\d{1,4}(?:\.\d{1,2})?)?(?:kg|%)?[)\]]?$/i;

export function parseScan(lines: readonly (readonly Word[])[]): ScanRead {
  const found: ScanRead["found"] = {};
  const spoiled = new Set<string>();
  // Which section the limbs below belong to. Muscle only once a title says so.
  let muscle = false;
  for (const words of lines) {
    const all = plain(words.map((word) => word.text).join(" "));
    if (/\b(?:analysis|segmental)\b/.test(all)) {
      muscle = /\b(?:lean|muscle)\b/.test(all) && !/\bfat\b/.test(all);
      continue;
    }
    if (OTHER_NUMBERS.test(all) || words.some((word) => /\d/.test(word.text) && !READABLE.test(word.text.trim()))) continue;
    for (const metric of SCAN_METRICS) {
      if (LIMBS.includes(metric.key) && !muscle) continue;
      // A second column starts after the first one's numbers. A name after another word ("Lean
      // weight") is a different thing, so it is not taken.
      const start = words.findIndex((_, index) => BEFORE.test(words[index - 1]?.text.trim() ?? "") && NAMES[metric.key].test(plain(words.slice(index).map((word) => word.text).join(" "))));
      if (start < 0) continue;
      const length = NAMES[metric.key].exec(plain(words.slice(start).map((word) => word.text).join(" ")))![0].split(" ").length;
      let used = 0, after = start;
      while (after < words.length && used < length) used += plain(words[after++].text).split(" ").filter(Boolean).length;
      const rest = words.slice(after);
      const numbers: { value: number; unit: string; word: Word }[] = [];
      let bracket = false;
      for (let index = 0; index < rest.length; index++) {
        const raw = rest[index].text.trim();
        // A printed reference range in brackets is not the reading.
        if (raw.startsWith("(") || raw.startsWith("[")) bracket = true;
        if (bracket) { if (/[)\]]$/.test(raw)) bracket = false; continue; }
        if (/^[~–-]$/.test(raw)) { numbers.pop(); index++; continue; }
        const match = NUMBER.exec(raw);
        if (!match) continue;
        const unit = (match[2] ?? (/^(%|kg)$/i.test(rest[index + 1]?.text ?? "") ? rest[index + 1].text : "")).toLowerCase();
        // "102%" beside a limb is a comparison, not its weight.
        if (metric.unit === "kg" && unit === "%") continue;
        numbers.push({ value: Number(match[1]), unit, word: rest[index] });
      }
      if (!numbers.length) continue;
      const [{ value, unit, word }] = numbers;
      const sure = numbers.length === 1 && unit === metric.unit && word.confidence >= SURE && value >= metric.min && value <= metric.max;
      if (!sure || found[metric.key] && found[metric.key].value !== value) spoiled.add(metric.key);
      else found[metric.key] = { value, box: word.bbox };
    }
  }
  for (const key of spoiled) delete found[key];
  return { found, unread: SCAN_METRICS.filter((metric) => !found[metric.key]).map((metric) => metric.key) };
}

/** A photo turned further than this can put one row's number beside another row's name. */
export const MAX_TILT = 1;

/**
 * How many degrees the printed lines are turned, from the reader's line baselines: the middle one of
 * those long enough to measure. Null when fewer than two are, so nobody can tell.
 */
export function tiltDegrees(baselines: readonly Box[]): number | null {
  const angles = baselines.filter((line) => line.x1 - line.x0 >= 100)
    .map((line) => Math.atan2(line.y1 - line.y0, line.x1 - line.x0) * 180 / Math.PI).sort((a, b) => a - b);
  if (angles.length < 2) return null;
  const middle = angles.length >> 1;
  return angles.length % 2 ? angles[middle] : (angles[middle - 1] + angles[middle]) / 2;
}
