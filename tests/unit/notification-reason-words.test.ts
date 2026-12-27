import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { endWords, reasonWords } from "@/components/admin/notifications/words";

/* Staff read why a message did not go. This reads the server's own source, so a new code can't ship without words. */

const source = (folder: string): string[] => readdirSync(folder, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts") && !file.includes(".test"))
  .map((file) => readFileSync(`${folder}/${file}`, "utf8"));
const outbox = readFileSync("convex/bookings/private/deliveryJobs.ts", "utf8");
const files = [...source("convex/notifications"), ...source("convex/shared/notifications"), outbox];

function codes() {
  const found = new Set<string>();
  const take = (text: string, pattern: RegExp) => { for (const match of text.matchAll(pattern)) found.add(match[1]!); };
  for (const text of files) {
    // Written where a reason, a try's code or a coming message's note is set.
    take(text, /\b(?:reason|code|stop|note|issue):\s*'([a-z]+(?:_[a-z]+)*)'/g);
    take(text, /\b(?:stopJob\([^;\n]*?,|refusal \?\?|skip\(app,|none\(|end\(|unsaid \?)\s*'([a-z]+(?:_[a-z]+)*)'/g);
    // Chosen between two on the same line, and the rules' notes.
    for (const [line] of text.matchAll(/\b(?:refusal:|none\()[^\n]*|\bcode: [^,;{}\n]*\?[^,;{}\n]*/g)) take(line, /[?:] '([a-z]+(?:_[a-z]+)*)'/g);
    take(text, /\bnote = '([a-z]+(?:_[a-z]+)*)'/g);
    // What the functions that say "why not" give back.
    for (const [body] of text.matchAll(/function (?:\w*Refusal|\w*Blocker|blocker|silentState|sendCode)\b[\s\S]*?\n}/g))
      take(body, /(?:return|\?|:|\?\?) '([a-z]+(?:_[a-z]+)*)'/g);
  }
  // The outbox's codes reach a job's try.
  take(outbox.match(/const ISSUE_TEXT[\s\S]*?\n};/)![0], /^\t([a-z_]+):/gm);
  // Not about a message to a guest: the answers to "send me a test", and what Meta thinks of a text.
  for (const code of ["not_sent", "bad_number", "incorrect_category", "other"]) found.delete(code);
  return [...found].sort();
}

describe("why a message did not go, in words", () => {
  it("has words for every code the server can return", () => {
    const all = codes();
    // The reading itself works: one of each way a code is written.
    expect(all).toEqual(expect.arrayContaining(["gone", "no_contact", "unreached", "no_answer", "no_address", "no_time", "already_here", "reopened", "never_told", "off", "stay_gone", "before_start", "too_close", "after_its_time", "booked_late", "before_night", "no_yes", "not_on_app", "bad_keys", "not_delivered", "not_started"]));
    expect(all.filter((code) => reasonWords(code) === reasonWords("a code nobody wrote"))).toEqual([]);
  });

  it("says what staff have to do, or what the guest already knows", () => {
    expect(endWords({ message: "dropped", state: "failed", reason: "unreached" })).toBe("Nobody could be reached. Call them.");
    expect(endWords({ message: "booked", state: "failed", reason: "off" })).toContain("Tell them it is on again.");
    expect(endWords({ message: "booked", state: "skipped", reason: "unchanged" })).toBe("They knew about it already");
    expect(endWords({ message: "booked", state: "skipped", reason: "off" })).toBe("");
    expect(endWords({ message: "moved", state: "skipped", reason: "unchanged" })).toBe("");
  });
});
