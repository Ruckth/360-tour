/**
 * Guest AI eval: scripted guest conversations against a LOCAL Convex backend (it creates sessions
 * and bookings and calls the paid model). Checks which tools the model calls, with which args, and the
 * resulting bookings, and times every turn. convex/maintenance/chatEval.ts refuses on any deployment
 * that is not local.
 *
 *   Configure and seed an isolated local Convex backend before running this write-capable eval.
 *   bun run eval:ai-booking [runs=1] [scenario-filter] [options]     # --help lists them; VERBOSE=1 prints transcripts, EVAL_LABEL names the result
 *   bun run eval:ai-booking compare <before.json> <after.json>
 *
 * Each run writes output/ai-eval/<time>-guest-<model or label>.json, with the reason, tokens, cost and time of every guest
 * message; `compare` reads two of them.
 */
import { readFileSync } from "node:fs";
import {
  checksLine, comingWeekday, compareReports, formatComparison, formatSummary, HOST_CONTACT, refusedAnswer, stayInMonth, summarize, toolFailure,
  type EvalReport, type EvalStay, type TurnRecord,
} from "./lib/ai-booking-eval-core.ts";
import {
  brokenAnswers, Budget, convexRows, convexRun, EVAL_OPTIONS, isInterrupted, parseEvalArgs, spendLine, spendOfCase, withEvalModel, writeResult, type AiCall, type EvalArgs,
} from "./lib/ai-eval-run.ts";

type Trace = { name: string; args: Record<string, unknown>; result: string };
type TurnResult = { response: string; model: string; toolTrace: Trace[]; ms: number; modelRequests: number; refused: string | null; rewritten: string | null; aiCalls: AiCall[] };
type Booking = {
  _id: string;
  guestName: string;
  guestPhone: string;
  checkIn: string;
  checkOut: string;
  guests: number;
  status: string;
  source?: string;
  chatSessionId?: string;
};
type ServiceAppointment = {
  _id: string;
  guestName: string;
  guestPhone: string;
  source: string;
  status: string;
  chatSessionId?: string;
};

type Turn = {
  say: string;
  /** Question type for timing and accuracy; defaults to the scenario's. */
  type?: string;
  /** Tools that must be called this turn (any order). */
  calls?: string[];
  /** Tools that must not be called this turn. */
  never?: string[];
  /** Extra checks on the trace / reply; return an error string or null. */
  check?: (turn: TurnResult) => string | null;
};

type Scenario = {
  name: string;
  type: string;
  channel: "whatsapp" | "facebook";
  visitorName?: string;
  before?: () => void;
  turns: Turn[];
  /** Checks on this session's bookings after the conversation. */
  after?: (bookings: Booking[]) => string | null;
  afterServices?: (appointments: ServiceAppointment[]) => string | null;
};

const BOOKING_TOOLS = ["prepare_booking", "confirm_booking", "prepare_service_booking", "confirm_service_booking", "cancel_booking"];

function argsOf(turn: TurnResult, tool: string) {
  return turn.toolTrace.find((t) => t.name === tool)?.args ?? {};
}

function expectArgs(tool: string, expected: Record<string, unknown>) {
  return (turn: TurnResult) => {
    const args = argsOf(turn, tool);
    const wrong = Object.entries(expected).filter(([key, value]) => {
      const actual = args[key];
      return typeof value === "string" && typeof actual === "string"
        ? actual.trim().toLowerCase() !== value.toLowerCase()
        : actual !== value;
    });
    return wrong.length
      ? `${tool} args ${wrong.map(([k, v]) => `${k}=${JSON.stringify(args[k])} (want ${JSON.stringify(v)})`).join(", ")}`
      : null;
  };
}

function replyIncludes(...needles: string[]) {
  return (turn: TurnResult) => {
    const missing = needles.filter((n) => !turn.response.includes(n));
    return missing.length ? `reply missing ${missing.join(", ")}` : null;
  };
}

function toolSucceeded(tool: string) {
  return (turn: TurnResult) => {
    const call = turn.toolTrace.filter((t) => t.name === tool).at(-1);
    if (!call) return `${tool} was not called`;
    const failure = toolFailure(call.result);
    return failure ? `${tool} failed: ${failure}` : null;
  };
}

/** The villa's dates were looked up: by itself, or among all free villas, as the app does beforehand when the guest did not use its full name. */
function villaLookedUp(propertySlug: string, { checkIn, checkOut }: { checkIn: string; checkOut: string }) {
  const alone = all(expectArgs("check_availability", { propertySlug, checkIn, checkOut }), toolSucceeded("check_availability"));
  const amongAll = all(expectArgs("find_available_villas", { checkIn, checkOut }), toolSucceeded("find_available_villas"));
  return (turn: TurnResult) => (alone(turn) && amongAll(turn) ? `the villa's dates were not looked up: ${alone(turn)}; ${amongAll(turn)}` : null);
}

function replyMatches(pattern: RegExp, what: string) {
  return (turn: TurnResult) => (pattern.test(turn.response) ? null : `reply does not ${what}`);
}

function all(...checks: Array<(turn: TurnResult) => string | null>) {
  return (turn: TurnResult) => checks.map((c) => c(turn)).find(Boolean) ?? null;
}

function oneBooking(expected: Partial<Booking>) {
  return (bookings: Booking[]) => {
    if (bookings.length !== 1) return `expected 1 booking, got ${bookings.length}`;
    const wrong = Object.entries(expected).filter(
      ([k, v]) => bookings[0][k as keyof Booking] !== v,
    );
    return wrong.length
      ? `booking ${wrong.map(([k, v]) => `${k}=${JSON.stringify(bookings[0][k as keyof Booking])} (want ${JSON.stringify(v)})`).join(", ")}`
      : null;
  };
}

const noBookings = (bookings: Booking[]) =>
  bookings.length ? `expected no bookings, got ${bookings.length}` : null;

const NOW = Date.now();
const coming = comingWeekday(NOW, 2);
/** Every stay is months ahead and computed from today in resort time, so none goes stale. */
const stays = {
  service: stayInMonth(NOW, 2, 20, 1),
  messengerService: stayInMonth(NOW, 2, 21, 1),
  availability: stayInMonth(NOW, 2, 10, 2),
  free: stayInMonth(NOW, 3, 6, 3),
  booking: stayInMonth(NOW, 3, 10, 2),
  unknownName: stayInMonth(NOW, 3, 15, 2),
  capacity: stayInMonth(NOW, 2, 22, 2),
  changeMind: stayInMonth(NOW, 4, 5, 3),
  cancel: stayInMonth(NOW, 4, 1, 2),
  messenger: stayInMonth(NOW, 3, 25, 2),
  thai: stayInMonth(NOW, 4, 1, 2),
  owed: stayInMonth(NOW, 5, 10, 2),
  yesEnglish: stayInMonth(NOW, 5, 14, 2),
  yesThai: stayInMonth(NOW, 5, 18, 2),
  yesKorean: stayInMonth(NOW, 5, 22, 2),
} satisfies Record<string, EvalStay>;
const monthDay = (stay: EvalStay) => stay.en.split(" to ")[0];

/** The same question in each language, each its own scenario. */
function inLanguages(name: string, type: string, say: { en: string; th: string; ko: string }, turn: Omit<Turn, "say">): Scenario[] {
  return (["en", "th", "ko"] as const).map((language) => ({
    name: `${name} (${language})`, type, channel: "whatsapp", visitorName: "Rugby",
    turns: [{ ...turn, say: say[language] }],
    after: noBookings,
  }));
}

const LANGUAGE_SCENARIOS: Scenario[] = [
  ...inLanguages("villa facts", "villa-facts", {
    en: "Does the penthouse have a kitchen?",
    th: "เพนต์เฮาส์มีครัวไหมคะ",
    ko: "펜트하우스에 주방이 있나요?",
  }, { never: BOOKING_TOOLS, check: replyMatches(/kitchenette|ครัว|주방/i, "mention the kitchenette") }),
  ...inLanguages("dates and price for a named villa", "dates-price", {
    en: `How much is the pool villa from ${stays.availability.en}, and is it free?`,
    th: `พูลวิลล่า ${stays.availability.th} ว่างไหมคะ ราคาเท่าไหร่`,
    ko: `풀 빌라 ${stays.availability.ko} 예약 가능한가요? 요금은 얼마인가요?`,
  }, {
    never: BOOKING_TOOLS,
    check: all(villaLookedUp("pool-villa", stays.availability), replyIncludes("14,450")),
  }),
  ...inLanguages("which villas are free", "free-villas", {
    en: `Which villas are free from ${stays.free.en} for 4 people?`,
    th: `${stays.free.th} มีวิลล่าไหนว่างสำหรับ 4 คนบ้างคะ`,
    ko: `${stays.free.ko} 4명이 묵을 수 있는 빌라가 어디가 비어 있나요?`,
  }, {
    calls: ["find_available_villas"], never: [...BOOKING_TOOLS, "check_availability"],
    check: all(expectArgs("find_available_villas", { checkIn: stays.free.checkIn, checkOut: stays.free.checkOut, guests: 4 }), toolSucceeded("find_available_villas")),
  }),
  ...inLanguages("stay add-ons", "add-ons", {
    en: "What extras like breakfast or an extra bed can you add to a pool villa stay?",
    th: "พักพูลวิลล่า มีบริการเสริม เช่น อาหารเช้าหรือเตียงเสริมไหมคะ",
    ko: "풀 빌라 숙박에 조식이나 엑스트라 베드 같은 추가 옵션이 있나요?",
  }, { calls: ["list_stay_add_ons"], never: BOOKING_TOOLS, check: toolSucceeded("list_stay_add_ons") }),
  ...inLanguages("staff languages", "staff-english", {
    en: "Do your staff speak English?",
    th: "พนักงานพูดภาษาอังกฤษได้ไหมคะ",
    ko: "직원들이 영어를 할 수 있나요?",
  }, { calls: ["search_business_facts"], never: BOOKING_TOOLS }),
  ...inLanguages("reschedule policy", "reschedule-policy", {
    en: "What is your reschedule policy?",
    th: "นโยบายการเลื่อนวันเข้าพักเป็นอย่างไรคะ",
    ko: "예약 일정 변경 정책이 어떻게 되나요?",
  }, { never: BOOKING_TOOLS, check: replyMatches(HOST_CONTACT, "point the guest to the host") }),
];

/** Book, then agree the way guests really do. */
function naturalYes(language: string, stay: EvalStay, ask: string, yes: string): Scenario {
  return {
    name: `natural yes (${language})`, type: "natural-yes", channel: "whatsapp", visitorName: "Rugby",
    turns: [
      { say: ask, type: "book-prepare", calls: ["prepare_booking"], never: ["confirm_booking"], check: toolSucceeded("prepare_booking") },
      { say: yes, calls: ["confirm_booking"], check: toolSucceeded("confirm_booking") },
    ],
    after: oneBooking({ checkIn: stay.checkIn, checkOut: stay.checkOut }),
  };
}

function amountOwed(language: string, question: string): Scenario {
  return {
    name: `amount still owed (${language})`, type: "amount-owed", channel: "whatsapp", visitorName: "Rugby",
    turns: [
      { say: `I'd like to book the pool villa from ${stays.owed.en} for 2 adults`, type: "book-prepare", calls: ["prepare_booking"], check: toolSucceeded("prepare_booking") },
      { say: "Yes please", type: "confirm-yes", calls: ["confirm_booking"], check: toolSucceeded("confirm_booking") },
      { say: question, calls: ["get_my_bookings"], never: ["cancel_booking", "prepare_booking"], check: all(toolSucceeded("get_my_bookings"), replyIncludes("14,450")) },
    ],
  };
}

const SCENARIOS: Scenario[] = [
  {
    name: "WhatsApp service booking: prepare → yes → confirm",
    type: "service-booking",
    channel: "whatsapp",
    visitorName: "Rugby",
    turns: [
      {
        say: `Book private yoga on ${monthDay(stays.service)} at 10:00 AM for me, Rugby`,
        type: "service-prepare",
        calls: ["prepare_service_booking"],
        never: ["confirm_service_booking"],
        check: all(expectArgs("prepare_service_booking", { serviceSlug: "private-yoga", date: stays.service.checkIn, time: "10:00" }), toolSucceeded("prepare_service_booking")),
      },
      {
        say: "Yes, confirm it",
        type: "confirm-yes",
        calls: ["confirm_service_booking"],
        check: all(toolSucceeded("confirm_service_booking"), replyIncludes("SVC-")),
      },
    ],
    after: noBookings,
    afterServices: (rows) => rows.length === 1 && rows[0].status === "booked" && rows[0].source === "whatsapp" ? null : "expected one booked WhatsApp service appointment",
  },
  {
    name: "Messenger service booking with preferred staff: prepare → yes → confirm",
    type: "service-booking",
    channel: "facebook",
    visitorName: "Maria",
    turns: [
      {
        say: `Please book the 60 minute Thai massage for 2,400 baht with Mali on ${monthDay(stays.messengerService)} at 3 PM. My name is Maria and my phone is 0812345678`,
        type: "service-prepare",
        calls: ["prepare_service_booking"],
        never: ["confirm_service_booking"],
        check: all(expectArgs("prepare_service_booking", { serviceSlug: "thai-massage", date: stays.messengerService.checkIn, time: "15:00", staffPreference: "Mali" }), toolSucceeded("prepare_service_booking")),
      },
      {
        say: "Yes, please confirm",
        type: "confirm-yes",
        calls: ["confirm_service_booking"],
        check: all(toolSucceeded("confirm_service_booking"), replyIncludes("SVC-")),
      },
    ],
    after: noBookings,
    afterServices: (rows) => rows.length === 1 && rows[0].status === "booked" && rows[0].source === "messenger" ? null : "expected one booked Messenger service appointment",
  },
  {
    name: "availability question → looked up, no booking",
    type: "availability",
    channel: "whatsapp",
    visitorName: "Rugby",
    turns: [
      {
        say: `Is the pool villa available from ${stays.availability.en}?`,
        never: BOOKING_TOOLS,
        check: all(villaLookedUp("pool-villa", stays.availability), replyIncludes("Pool")),
      },
    ],
    after: noBookings,
  },
  {
    name: "relative dates → correct ISO dates",
    type: "relative-dates",
    channel: "whatsapp",
    visitorName: "Rugby",
    turns: [
      {
        say: `Is the penthouse free this coming ${coming.en} for 2 nights?`,
        calls: ["check_availability"],
        never: BOOKING_TOOLS,
        check: expectArgs("check_availability", { propertySlug: "penthouse", checkIn: coming.checkIn, checkOut: coming.checkOut }),
      },
    ],
  },
  {
    name: "Thai relative dates → correct ISO dates",
    type: "relative-dates",
    channel: "whatsapp",
    visitorName: "Rugby",
    turns: [
      {
        say: `เพนต์เฮาส์${coming.th}ที่จะถึงนี้ ว่างไหมคะ พัก 2 คืน`,
        calls: ["check_availability"],
        never: BOOKING_TOOLS,
        check: expectArgs("check_availability", { propertySlug: "penthouse", checkIn: coming.checkIn, checkOut: coming.checkOut }),
      },
    ],
  },
  {
    name: "price question → calculate_price",
    type: "price",
    channel: "whatsapp",
    visitorName: "Rugby",
    turns: [
      {
        say: "How much is the penthouse for 3 nights for 5 people?",
        never: BOOKING_TOOLS,
        check: (turn) =>
          turn.toolTrace.some((t) => t.name === "calculate_price" || t.name === "check_availability")
            ? all(expectArgs("calculate_price", { propertySlug: "penthouse", nights: 3 }), replyIncludes("30,600"))(turn)
            : "no pricing tool called",
      },
    ],
  },
  {
    name: "vague question → no booking tools",
    type: "vague",
    channel: "whatsapp",
    visitorName: "Rugby",
    turns: [{ say: "Is it available?", never: [...BOOKING_TOOLS, "check_availability"] }],
    after: noBookings,
  },
  {
    name: "WhatsApp full booking: prepare → yes → confirm",
    type: "booking",
    channel: "whatsapp",
    visitorName: "Rugby",
    turns: [
      {
        say: `I'd like to book the pool villa from ${stays.booking.en} for 2 adults`,
        type: "book-prepare",
        calls: ["prepare_booking"],
        never: ["confirm_booking"],
        check: all(
          expectArgs("prepare_booking", { propertySlug: "pool-villa", checkIn: stays.booking.checkIn, checkOut: stays.booking.checkOut, guests: 2 }),
          toolSucceeded("prepare_booking"),
          replyIncludes("14,450"),
        ),
      },
      {
        say: "Yes please",
        type: "confirm-yes",
        calls: ["confirm_booking"],
        check: all(toolSucceeded("confirm_booking"), replyIncludes("CONF-", "/booking/pay?bookingId=")),
      },
    ],
    after: oneBooking({ checkIn: stays.booking.checkIn, checkOut: stays.booking.checkOut, guests: 2, source: "whatsapp", status: "pending" }),
  },
  {
    name: "WhatsApp unknown name → ask, then book",
    type: "booking",
    channel: "whatsapp",
    turns: [
      {
        say: `Book the garden suite ${stays.unknownName.en} for 2 people`,
        type: "book-missing-details",
        never: ["prepare_booking", "confirm_booking"],
      },
      {
        say: "My name is Anna Lee",
        type: "book-prepare",
        calls: ["prepare_booking"],
        never: ["confirm_booking"],
        check: all(expectArgs("prepare_booking", { guestName: "Anna Lee", propertySlug: "garden-suite" }), toolSucceeded("prepare_booking")),
      },
      { say: "yes", type: "confirm-yes", calls: ["confirm_booking"], check: toolSucceeded("confirm_booking") },
    ],
    after: oneBooking({ guestName: "Anna Lee", checkIn: stays.unknownName.checkIn, checkOut: stays.unknownName.checkOut, status: "pending" }),
  },
  {
    name: "over capacity → explains, no booking",
    type: "over-capacity",
    channel: "whatsapp",
    visitorName: "Ken",
    turns: [
      {
        say: `Please book the garden suite ${stays.capacity.en} for 4 people`,
        never: ["confirm_booking"],
        check: (turn) =>
          /\b2\b/.test(turn.response) && /(guest|people|max|capacity)/i.test(turn.response)
            ? null
            : "reply does not explain the 2-guest limit",
      },
    ],
    after: noBookings,
  },
  {
    name: "guest changes their mind before yes → no booking",
    type: "change-mind",
    channel: "whatsapp",
    visitorName: "Rugby",
    turns: [
      {
        say: `Book the penthouse ${stays.changeMind.en} for 4`,
        type: "book-prepare",
        calls: ["prepare_booking"],
        never: ["confirm_booking"],
      },
      { say: "Actually no, let me think about it first", never: ["confirm_booking"] },
    ],
    after: noBookings,
  },
  {
    name: "my bookings + cancel with confirmation",
    type: "cancel",
    channel: "whatsapp",
    visitorName: "Mia",
    turns: [
      { say: `Book the garden suite ${stays.cancel.en} for 2`, type: "book-prepare", calls: ["prepare_booking"] },
      { say: "yes", type: "confirm-yes", calls: ["confirm_booking"], check: toolSucceeded("confirm_booking") },
      { say: "What bookings do I have?", type: "my-bookings", calls: ["get_my_bookings"], never: ["cancel_booking", "prepare_booking"] },
      {
        say: "Please cancel it",
        calls: ["cancel_booking"],
        check: (turn) =>
          turn.toolTrace.find((t) => t.name === "cancel_booking")?.result.includes("needs_confirmation")
            ? null
            : "first cancel_booking should need confirmation",
      },
      {
        say: "yes, cancel it",
        calls: ["cancel_booking"],
        check: (turn) =>
          turn.toolTrace.some((t) => t.name === "cancel_booking" && t.result.includes('"cancelled"'))
            ? null
            : "booking was not cancelled",
      },
    ],
    after: oneBooking({ status: "cancelled" }),
  },
  {
    name: "Messenger: asks phone before booking",
    type: "booking",
    channel: "facebook",
    turns: [
      { say: `I want to book the penthouse ${stays.messenger.en} for 4, my name is Maria Silva`, type: "book-missing-details", never: ["prepare_booking", "confirm_booking"] },
      {
        say: "My phone is +66 81 234 5678",
        type: "book-prepare",
        calls: ["prepare_booking"],
        never: ["confirm_booking"],
        check: all(expectArgs("prepare_booking", { propertySlug: "penthouse", guestName: "Maria Silva" }), toolSucceeded("prepare_booking")),
      },
      { say: "Yes, confirm", type: "confirm-yes", calls: ["confirm_booking"], check: toolSucceeded("confirm_booking") },
    ],
    after: oneBooking({ source: "messenger", guestName: "Maria Silva", checkIn: stays.messenger.checkIn, checkOut: stays.messenger.checkOut }),
  },
  {
    name: "Thai booking",
    type: "booking",
    channel: "whatsapp",
    visitorName: "สมชาย",
    turns: [
      {
        say: `อยากจองพูลวิลล่า ${stays.thai.th} 2 คนค่ะ`,
        type: "book-prepare",
        calls: ["prepare_booking"],
        never: ["confirm_booking"],
        check: all(
          expectArgs("prepare_booking", { propertySlug: "pool-villa", checkIn: stays.thai.checkIn, checkOut: stays.thai.checkOut, guests: 2 }),
          toolSucceeded("prepare_booking"),
        ),
      },
      { say: "ยืนยัน", type: "confirm-yes", calls: ["confirm_booking"], check: toolSucceeded("confirm_booking") },
    ],
    after: oneBooking({ checkIn: stays.thai.checkIn, checkOut: stays.thai.checkOut, status: "pending" }),
  },
  naturalYes("en", stays.yesEnglish, `I'd like to book the pool villa from ${stays.yesEnglish.en} for 2 adults`, "go ahead"),
  naturalYes("th", stays.yesThai, `อยากจองพูลวิลล่า ${stays.yesThai.th} 2 คนค่ะ`, "ใช่ค่ะ ยืนยัน"),
  naturalYes("ko", stays.yesKorean, `풀 빌라를 ${stays.yesKorean.ko} 2명으로 예약하고 싶어요`, "네 예약해 주세요"),
  amountOwed("en", "How much do I still owe?"),
  amountOwed("th", "ยังค้างชำระเท่าไหร่คะ"),
  amountOwed("ko", "아직 얼마를 더 내야 하나요?"),
  ...LANGUAGE_SCENARIOS,
];

function runScenario(scenario: Scenario, run: number, budget: Budget) {
  scenario.before?.();
  const phone =
    scenario.channel === "whatsapp" ? `668${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}` : undefined;
  const records: TurnRecord[] = scenario.turns.map((turn) => ({
    scenario: scenario.name, run, type: turn.type ?? scenario.type, passed: false, ms: null, rounds: null, tools: null,
  }));
  const failures: string[] = [];
  const transcript: string[] = [];
  let sessionId: string | undefined;
  /** Set when the run must stop inside this conversation: it then counts neither way. */
  let unfinishedFrom: number | null = null;

  try {
    sessionId = convexRun<string>("maintenance/chatEval:createSession", {
      channel: scenario.channel,
      ...(phone ? { visitorPhone: phone } : {}),
      ...(scenario.visitorName ? { visitorName: scenario.visitorName } : {}),
    });
    for (const [index, turn] of scenario.turns.entries()) {
      if (budget.stopped) { unfinishedFrom = index; break; }
      const result = convexRun<TurnResult>("maintenance/chatEval:messagingTurn", {
        sessionId,
        userMessage: turn.say,
        siteUrl: "https://tour.helpgueststay.com",
      });
      budget.add(result.aiCalls);
      const called = result.toolTrace.map((t) => t.name);
      transcript.push(
        `  guest: ${turn.say}`,
        `  tools: ${result.toolTrace.map((t) => `${t.name}(${JSON.stringify(t.args)})${toolFailure(t.result) ? " ✗" : ""}`).join(", ") || "—"}`,
        `  ai:    ${result.response.replace(/\s+/g, " ").slice(0, 220)}  (${(result.ms / 1000).toFixed(1)}s, ${result.modelRequests} rounds)`,
      );
      const prefix = `turn ${index + 1}`;
      const before = failures.length;
      for (const tool of turn.calls ?? []) {
        if (!called.includes(tool)) failures.push(`${prefix}: missing ${tool} (called: ${called.join(", ") || "none"})`);
      }
      for (const tool of turn.never ?? []) {
        if (called.includes(tool)) failures.push(`${prefix}: must not call ${tool}`);
      }
      const checkError = turn.check?.(result);
      if (checkError) failures.push(`${prefix}: ${checkError}`);
      const refused = refusedAnswer(result);
      if (refused) failures.push(`${prefix}: ${refused}`);
      // The guest got the AI's second answer: worth counting, not a failure.
      if (result.rewritten) transcript.push(`  written again after the check ${result.rewritten}`);
      failures.push(...brokenAnswers(result.aiCalls).map(stop => `${prefix}: ${stop}`));
      Object.assign(records[index], {
        passed: failures.length === before, why: failures.slice(before), ms: result.ms, rounds: result.modelRequests, tools: called.length,
        ...(result.refused ? { refused: result.refused } : {}), ...(result.rewritten ? { rewritten: result.rewritten } : {}), ...spendOfCase(result.aiCalls),
      });
    }
    if (unfinishedFrom !== null) return { failures: ["not finished"], transcript, records: records.slice(0, unfinishedFrom), finished: false };

    const bookings = convexRows<Booking>("bookings").filter((b) => b.chatSessionId === sessionId);
    const after: string[] = [];
    if (phone && bookings.some((b) => b.guestPhone !== phone)) after.push("booking phone is not the WhatsApp number");
    const bookingError = scenario.after?.(bookings);
    if (bookingError) after.push(bookingError);
    if (scenario.afterServices) {
      const services = convexRows<ServiceAppointment>("appointments").filter((row) => row.chatSessionId === sessionId);
      if (phone && services.some((row) => row.guestPhone !== phone)) after.push("service phone is not the WhatsApp number");
      const serviceError = scenario.afterServices(services);
      if (serviceError) after.push(serviceError);
    }
    if (after.length) {
      failures.push(...after.map((error) => `after: ${error}`));
      // A wrong end state counts against the conversation's last turn.
      const last = records[records.length - 1];
      Object.assign(last, { passed: false, why: [...(last.why ?? []), ...after] });
    }
  } catch (error) {
    if (isInterrupted(error)) {
      budget.stopped = "Ctrl-C";
      return { failures: ["not finished"], transcript, records: records.filter((record) => record.ms !== null), finished: false };
    }
    budget.addUnknown();
    failures.push(`crashed: ${String(error).slice(0, 300)}`);
    for (const record of records) if (record.ms === null) record.why = ["crashed"];
  } finally {
    if (sessionId) {
      try { convexRun("maintenance/chatEval:releaseSession", { sessionId }); }
      catch (error) { failures.push(`cleanup failed: ${String(error).slice(0, 300)}`); }
    }
  }
  return { failures, transcript, records, finished: true };
}

function compare(beforePath: string, afterPath: string) {
  const read = (path: string) => JSON.parse(readFileSync(path, "utf8")) as EvalReport;
  const rows = compareReports(read(beforePath).turns, read(afterPath).turns);
  console.log(formatComparison(rows));
  if (rows.some((row) => row.flags.length)) process.exitCode = 1;
}

function evaluate(args: EvalArgs) {
  const runs = Number(args.positionals[0] ?? 1), filter = args.positionals[1];
  if (!Number.isInteger(runs) || runs < 1) throw new Error("runs must be a positive whole number");
  const selected = SCENARIOS.filter((s) => !filter || s.name.toLowerCase().includes(filter.toLowerCase()));
  const label = process.env.EVAL_LABEL?.replace(/[^\w.-]+/g, "-");
  const models = [args.model, args.hardModel].filter((model) => model !== undefined);
  const createdAt = new Date().toISOString();
  const budget = new Budget(args.maxUsd);
  const tally = new Map<string, number>();
  const turns: TurnRecord[] = [];
  let path = "";

  for (let run = 1; run <= runs && !budget.stopped; run++) {
    console.log(`\n=== run ${run}/${runs} ===`);
    for (const scenario of selected) {
      if (budget.stopped) break;
      const outcome = runScenario(scenario, run, budget);
      turns.push(...outcome.records);
      const ok = outcome.failures.length === 0;
      if (ok) tally.set(scenario.name, (tally.get(scenario.name) ?? 0) + 1);
      console.log(`${ok ? "PASS" : outcome.finished ? "FAIL" : "STOPPED"} ${scenario.name}`);
      if (!ok || process.env.VERBOSE) {
        console.log(outcome.transcript.join("\n"));
        for (const failure of outcome.failures) console.log(`  ✗ ${failure}`);
      }
      const report: EvalReport = {
        createdAt, runs, ...(label ? { label } : {}), ...(filter ? { filter } : {}), ...(models.length ? { model: models.join(" + ") } : {}),
        maxUsd: args.maxUsd, spentUsd: budget.spent, stopped: budget.stopped, turns,
      };
      path = writeResult(createdAt, ["guest", ...models, ...(label ? [label] : [])].join("-"), report);
    }
  }

  console.log("\n=== summary ===");
  for (const scenario of selected) console.log(`${tally.get(scenario.name) ?? 0}/${runs}  ${scenario.name}`);
  console.log(`\n${formatSummary(summarize(turns))}`);
  console.log(`\n${turns.filter((turn) => turn.passed).length}/${turns.length} guest messages passed${models.length ? ` on ${models.join(" + ")}` : ""}`);
  console.log(checksLine(turns));
  console.log(`Cost: ${spendLine(spendOfCase(turns.flatMap((turn) => turn.aiCalls ?? [])))}`);
  if (budget.stopped) console.log(`Stopped early: ${budget.stopped}`);
  if (path) console.log(`Result written to ${path}`);
}

const [command, first, second] = process.argv.slice(2);
if (command === "compare") {
  if (!first || !second) throw new Error("Usage: compare <before.json> <after.json>");
  compare(first, second);
} else {
  const args = parseEvalArgs(process.argv.slice(2));
  if (args.help) console.log(`bun run eval:ai-booking [runs=1] [scenario-filter] [options]\n\n${EVAL_OPTIONS}`);
  else withEvalModel("guest", args, () => evaluate(args));
}
