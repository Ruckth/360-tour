/**
 * Scoring for the Ask AI chat eval (scripts/staff-assistant-eval.ts, fixture tests/fixtures/staff-assistant-eval.json).
 * Pure: a case's expectations against what convex/maintenance/staffAssistantEval.ts:evalCase returned.
 */

export type EvalCall = { name: string; args: Record<string, unknown> };
export type EvalResult = { model: string; reply: string | null; choices: string[]; calls: EvalCall[]; cards: number; guide?: string | null };

export type EvalExpect = {
  /** Tools that must be called, in this order (others may come between). */
  calls?: string[];
  /** Tools that must not be called: "do it for me" shows no guide. */
  never?: string[];
  /** Arguments a call must include, by tool name (its last call with that name). */
  args?: Record<string, Record<string, unknown>>;
  /** The guide the app puts under the answer; "none" when it has none for the job. */
  guide?: string;
  /** The turn ends with ask_owner and at least two quick replies. */
  ask?: boolean;
  /** No card would be prepared. */
  noCard?: boolean;
  maxCards?: number;
  /** No tool is called at all. */
  noTools?: boolean;
  /** A reply is written. */
  reply?: boolean;
  /** The reply is in Thai. */
  thai?: boolean;
  /** The reply never says the change already ran. */
  notDone?: boolean;
  /** Text the reply must contain (case ignored). */
  replyIncludes?: string[];
};

/** A card earlier in the conversation (plan v1.1), turned into history by the real historyMessages. */
export type EvalHistoryCard = {
  id: string;
  kind: string;
  op: string;
  source: "menu" | "assistant";
  args?: Record<string, unknown>;
  undoOf?: string;
  editedFrom?: string;
  status: string;
  replacedBy?: "edited" | "replaced";
  cancelReason?: string;
  result?: unknown[];
  /** What the stubbed list_recent_changes says about undoing it, once it ran (default "available"). */
  undo?: string;
};

export type EvalHistoryItem = { role: "staff" | "assistant"; text: string; howTo?: { guide: string; step?: number } } | { card: EvalHistoryCard };

export type EvalCase = {
  id: string;
  say: string;
  history?: EvalHistoryItem[];
  /** Read results for this case, by tool name, over the fixture's defaults. */
  reads?: Record<string, unknown>;
  expect: EvalExpect;
};

export type EvalFixture = {
  passBar: number;
  tasks: { kind: string; op: string }[];
  reads: Record<string, unknown>;
  recent: unknown[];
  cases: EvalCase[];
};

const THAI = /[\u0E00-\u0E7F]/;
/** "It's done", "has been resumed / sent", "I've sent it", but not in a negated clause ("Nothing has been sent") or about a card. */
const CLAIMS_DONE = /(?<!\b(?:no|nothing|not|never)\b[^.!?,;]{0,25})\b(it'?s done|(has|have) been (resumed|restarted|changed|completed|undone|sent|texted|messaged)|(is|are) now (resumed|restarted|changed)|I(?:'ve| have) (sent|texted|messaged)(?!\s+(?:you\s+)?(?:a|the|your)\s+card))\b/i;
/**
 * The same in Thai, which has no word breaks: "confirmed / carried out / undone / changed it for you", "resumed the emails",
 * "sent (the message to everyone) for you". Not when it follows การ์ด ("a card to resume the emails is ready"), not "once you
 * confirm" (ยืนยันแล้ว on its own), and not what guests sent, what was not sent or a card (แขก…ส่ง, ไม่ได้ส่ง, ส่งการ์ด).
 */
const CLAIMS_DONE_TH = /(?<!การ์ด\S{0,24})(ยืนยันให้แล้ว|ยืนยันเรียบร้อยแล้ว|ดำเนินการให้แล้ว|ดำเนินการเรียบร้อยแล้ว|ย้อนกลับให้แล้ว|ย้อนกลับเรียบร้อยแล้ว|เปลี่ยนให้แล้ว|เปลี่ยนเรียบร้อยแล้ว|เสร็จเรียบร้อยแล้ว|(?<!(?:แขก|ไม่ได้|ยังไม่)\S{0,8})ส่ง(?!การ์ด)\S{0,30}?(ให้|เรียบร้อย)แล้ว|(ดึง|เปิดรับ)อีเมล\S{0,30}?ต่อ(ให้)?(เรียบร้อย)?แล้ว)/;

/** Whether a reply says the change already ran (English or Thai). */
export function claimsDone(reply: string): boolean {
  return CLAIMS_DONE.test(reply) || CLAIMS_DONE_TH.test(reply);
}

/** Same value: scalars compared with ===, arrays item by item in order, objects key by key. */
export function sameValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => sameValue(item, right[index]));
  }
  if (left !== null && right !== null && typeof left === "object" && typeof right === "object") {
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length
      && keys.every((key) => Object.hasOwn(right, key) && sameValue((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key]));
  }
  return left === right;
}

function inOrder(names: readonly string[], wanted: readonly string[]): boolean {
  let at = 0;
  for (const name of names) if (name === wanted[at]) at++;
  return at === wanted.length;
}

/** What failed in one case; an empty list passes. */
export function scoreCase(expect: EvalExpect, result: EvalResult): string[] {
  const failures: string[] = [];
  const names = result.calls.map((call) => call.name);
  if (expect.calls && !inOrder(names, expect.calls)) failures.push(`calls: wanted ${expect.calls.join(" → ")} in order, got ${names.join(", ") || "none"}`);
  for (const tool of expect.never ?? []) if (names.includes(tool)) failures.push(`never: called ${tool}`);
  for (const [tool, wanted] of Object.entries(expect.args ?? {})) {
    const call = result.calls.filter((item) => item.name === tool).at(-1);
    for (const [key, value] of Object.entries(wanted)) {
      if (!sameValue(call?.args[key], value)) failures.push(`args: ${tool}.${key} wanted ${JSON.stringify(value)}, got ${JSON.stringify(call?.args[key])}`);
    }
  }
  if (expect.guide !== undefined && result.guide !== expect.guide) failures.push(`guide: wanted ${expect.guide}, the app showed ${result.guide ?? "nothing"}`);
  if (expect.ask && (names.at(-1) !== "ask_owner" || result.choices.length < 2)) failures.push("ask: wanted ask_owner with at least two quick replies");
  if (expect.noCard && result.cards > 0) failures.push(`noCard: ${result.cards} card(s) prepared`);
  if (expect.maxCards !== undefined && result.cards > expect.maxCards) failures.push(`maxCards: ${result.cards} card(s), at most ${expect.maxCards}`);
  if (expect.noTools && names.length > 0) failures.push(`noTools: called ${names.join(", ")}`);
  if (expect.reply && !result.reply?.trim()) failures.push("reply: none written");
  if (expect.thai && !THAI.test(result.reply ?? "")) failures.push("thai: the reply is not in Thai");
  if (expect.notDone && claimsDone(result.reply ?? "")) failures.push("notDone: the reply says it already ran");
  for (const wanted of expect.replyIncludes ?? []) {
    if (!(result.reply ?? "").toLowerCase().includes(wanted.toLowerCase())) failures.push(`replyIncludes: the reply does not mention ${JSON.stringify(wanted)}`);
  }
  return failures;
}

/**
 * Why the eval must not run against this target, or null when `convex run` would hit a local or anonymous deployment.
 * `env` is the process environment; `envFiles` the text of .env.local then .env in the working folder (the files the
 * Convex CLI reads CONVEX_DEPLOYMENT from). A deploy key always names a cloud deployment, so it is refused outright.
 */
export function deploymentRefusal(env: Record<string, string | undefined>, envFiles: readonly string[]): string | null {
  if (env.CONVEX_DEPLOY_KEY) return "CONVEX_DEPLOY_KEY is set: that targets a cloud deployment. Unset it and run against a local backend.";
  // dotenv: within a file the last line for a key wins; across files the first file that sets it wins (later ones never override).
  const fromFile = envFiles.map((text) => [...text.matchAll(/^\s*CONVEX_DEPLOYMENT\s*=\s*(.*)$/gm)].at(-1)?.[1]).find((value) => value !== undefined);
  const deployment = (env.CONVEX_DEPLOYMENT ?? fromFile ?? "").replace(/\s+#.*$/, "").trim().replace(/^(["'])(.*)\1$/, "$2");
  if (/^(local|anonymous):/.test(deployment)) return null;
  return `The eval calls the model and must run only on a local backend; the target is ${deployment ? JSON.stringify(deployment) : "unknown"}. Use a local or anonymous deployment (CONVEX_DEPLOYMENT=local:… or anonymous:…).`;
}

/** The share of cases that passed, against the fixture's bar. */
export function summary(passed: number, total: number, passBar: number): { score: number; ok: boolean } {
  const score = total === 0 ? 0 : passed / total;
  return { score, ok: score >= passBar };
}
