/**
 * A person's weekly hours and breaks in the therapist editor, which shows one shift and one break for the
 * chosen days. The one rule for saving them: three versions are compared for each weekday, as it was opened,
 * as it is stored now and as the form would save it.
 * - A day only this person changed is saved as they have it.
 * - A day only a colleague changed keeps the colleague's value.
 * - A day both changed, to different values, is a clash; it is shown and nothing is saved before one is chosen.
 * Hours and break are compared apart, so one can be mine and the other theirs. Only a day that starts or stops
 * being worked is compared whole: a break without its shift means nothing.
 */
export type Shift = { start: string; end: string };
export type Break = Shift & { label: string };
export type Week = { workingHours: ({ weekday: number } & Shift)[]; breaks: ({ weekday: number } & Break)[] };

/** What the person did to the form. A part they left alone is absent, and follows what is stored. */
export type WeekEdit = { on: number[]; off: number[]; shift?: Shift; rest?: Break & { on: boolean } };

/** The three versions, `mine` being the week the edits are made to: as opened, until a clash was settled. */
export type WeekDraft = { opened: Week; mine: Week; edit: WeekEdit };
export type WeekClash = { weekday: number; part: "hours" | "break" | "day"; theirs: Week; mine: Week };

const DAYS = [0, 1, 2, 3, 4, 5, 6];
const NO_EDIT: WeekEdit = { on: [], off: [] };
const DEFAULT_SHIFT: Shift = { start: "09:00", end: "18:00" };
const DEFAULT_BREAK: Break = { start: "12:00", end: "13:00", label: "Lunch" };

export const NEW_WEEK: Week = {
  workingHours: DAYS.map((weekday) => ({ weekday, ...DEFAULT_SHIFT })),
  breaks: DAYS.map((weekday) => ({ weekday, ...DEFAULT_BREAK })),
};

const rowKey = (row: Shift & { label?: string }) => `${row.start} ${row.end} ${row.label?.trim() ?? ""}`;
const rowsKey = (rows: readonly (Shift & { label?: string })[]) => rows.map(rowKey).sort().join("\n");
const on = <Row extends { weekday: number }>(rows: readonly Row[], weekday: number) => rows.filter((row) => row.weekday === weekday);
export const dayOf = (week: Week, weekday: number): Week => ({ workingHours: on(week.workingHours, weekday), breaks: on(week.breaks, weekday) });
const works = (week: Week, weekday: number) => on(week.workingHours, weekday).length > 0;
const dayKey = (day: Week) => `${rowsKey(day.workingHours)}|${rowsKey(day.breaks)}`;
export const sameWeek = (a: Week, b: Week) => DAYS.every((day) => dayKey(dayOf(a, day)) === dayKey(dayOf(b, day)));

/** The row most days have, the earliest day's among equals: what the form's one shift, or one break, stands for. */
function usual<Row extends Shift & { label?: string }>(rows: readonly Row[]): Row | undefined {
  const count = new Map<string, number>();
  for (const row of rows) count.set(rowKey(row), (count.get(rowKey(row)) ?? 0) + 1);
  const most = Math.max(...count.values());
  return rows.find((row) => count.get(rowKey(row)) === most);
}

/** The week as the form shows it: its days, usual shift and usual break, and the days that differ from those. */
export function shownWeek(week: Week) {
  const days = DAYS.filter((day) => works(week, day));
  const shift = usual(week.workingHours), rest = usual(week.breaks);
  const differs = days.filter((day) => {
    const { workingHours, breaks } = dayOf(week, day);
    return rowsKey(workingHours) !== rowsKey(shift ? [shift] : []) || rowsKey(breaks) !== rowsKey(rest ? [rest] : []);
  });
  return { days, shift, rest, differs };
}

/**
 * The week with the edits made to it. A new shift or break replaces the usual one where a day has exactly that;
 * a day with another keeps its own. An added day gets what the form shows.
 */
function edited(week: Week, edit: WeekEdit, shown: { shift: Shift; rest?: Break }): Week {
  const from = shownWeek(week);
  const shift = (day: number): Shift[] => {
    if (edit.off.includes(day)) return [];
    const rows = on(week.workingHours, day);
    if (!rows.length) return edit.on.includes(day) ? [shown.shift] : [];
    return edit.shift && from.shift && rowsKey(rows) === rowKey(from.shift) ? [edit.shift] : rows;
  };
  const rest = (day: number): Break[] => {
    if (edit.off.includes(day)) return [];
    const rows = on(week.breaks, day);
    if (!works(week, day)) return edit.on.includes(day) && shown.rest ? [shown.rest] : rows;
    if (!edit.rest) return rows;
    if (!edit.rest.on) return [];
    // No day had a break: every working day gets it. Else only the days with the usual one.
    return !from.rest || rowsKey(rows) === rowKey(from.rest) ? [breakOf(edit.rest)] : rows;
  };
  return {
    workingHours: DAYS.flatMap((weekday) => shift(weekday).map(({ start, end }) => ({ weekday, start, end }))),
    breaks: DAYS.flatMap((weekday) => rest(weekday).map((row) => ({ weekday, ...breakOf(row) }))),
  };
}
const breakOf = ({ start, end, label }: Break): Break => ({ start, end, label: label.trim() });

/** The rule itself, day by day. Until a clash is settled, `week` holds my version of that day. */
export function mergeWeeks(opened: Week, stored: Week, mine: Week): { week: Week; clashes: WeekClash[] } {
  const week: Week = { workingHours: [], breaks: [] };
  const clashes: WeekClash[] = [];
  /** Whose version of one part of a day stands. */
  const pick = (weekday: number, part: WeekClash["part"], key: (day: Week) => string) => {
    const [was, theirs, ours] = [opened, stored, mine].map((version) => dayOf(version, weekday)) as [Week, Week, Week];
    if (key(ours) === key(was) || key(ours) === key(theirs)) return theirs;
    if (key(theirs) !== key(was)) clashes.push({ weekday, part, theirs, mine: ours });
    return ours;
  };
  for (const weekday of DAYS) {
    if (works(opened, weekday) !== works(stored, weekday) || works(opened, weekday) !== works(mine, weekday)) {
      const day = pick(weekday, "day", dayKey);
      week.workingHours.push(...day.workingHours);
      week.breaks.push(...day.breaks);
    } else {
      week.workingHours.push(...pick(weekday, "hours", (day) => rowsKey(day.workingHours)).workingHours);
      week.breaks.push(...pick(weekday, "break", (day) => rowsKey(day.breaks)).breaks);
    }
  }
  return { week, clashes };
}

/** What the form shows and would save now, over what is stored now. */
export function planWeek({ opened, mine, edit }: WeekDraft, stored: Week) {
  // An added day gets the shift and break on screen, which follow what is stored where this person left them alone.
  const others = shownWeek(mergeWeeks(opened, stored, edited(mine, { ...edit, on: [] }, { shift: DEFAULT_SHIFT })).week);
  const before = shownWeek(mine);
  const shift: Shift = edit.shift ?? others.shift ?? before.shift ?? DEFAULT_SHIFT;
  const usualRest = others.days.length ? others.rest : before.rest;
  const rest = edit.rest ? { ...edit.rest } : { ...(usualRest ?? before.rest ?? DEFAULT_BREAK), on: Boolean(usualRest) };
  const merged = mergeWeeks(opened, stored, edited(mine, edit, { shift, rest: rest.on ? breakOf(rest) : undefined }));
  return { ...merged, shift: { start: shift.start, end: shift.end }, rest: { on: rest.on, start: rest.start, end: rest.end, label: rest.label } };
}

export const openWeek = (stored: Week): WeekDraft => ({ opened: stored, mine: stored, edit: NO_EDIT });

/**
 * A change to the shift or the break. With a colleague's save in and nothing left to choose, it is made to the week as
 * it is now: a value set back to what the form opened with is a change of mine, not a part I left alone.
 */
export function editWeek(draft: WeekDraft, stored: Week, patch: Partial<WeekEdit>): WeekDraft {
  const { week, clashes } = planWeek(draft, stored);
  const from = clashes.length || sameWeek(draft.opened, stored) ? draft : { opened: stored, mine: week, edit: NO_EDIT };
  return { ...from, edit: { ...from.edit, ...patch } };
}

/** One tap on a weekday: off when it is shown as worked, else on. */
export function toggleDay(draft: WeekDraft, stored: Week, weekday: number): WeekDraft {
  const add = !works(planWeek(draft, stored).week, weekday);
  const { edit } = draft;
  let { opened, mine } = draft;
  // A colleague turned this day on or off meanwhile: the tap answers what they saved.
  if (works(opened, weekday) !== works(stored, weekday)) {
    const theirs = (week: Week): Week => ({
      workingHours: [...week.workingHours.filter((row) => row.weekday !== weekday), ...on(stored.workingHours, weekday)],
      breaks: [...week.breaks.filter((row) => row.weekday !== weekday), ...on(stored.breaks, weekday)],
    });
    opened = theirs(opened);
    mine = theirs(mine);
  }
  const without = (days: number[]) => days.filter((day) => day !== weekday);
  return {
    opened, mine,
    edit: {
      ...edit,
      on: add && !works(mine, weekday) ? [...without(edit.on), weekday] : without(edit.on),
      off: !add && works(mine, weekday) ? [...without(edit.off), weekday] : without(edit.off),
    },
  };
}

/** Every clash settled one way. What was chosen becomes the version later edits are made to. */
export function settleWeek(draft: WeekDraft, stored: Week, keep: "mine" | "theirs"): WeekDraft {
  const { week, clashes } = planWeek(draft, stored);
  const of = (rows: Week, weekday: number, part: WeekClash["part"]) => ({
    workingHours: part === "break" ? [] : on(rows.workingHours, weekday),
    breaks: part === "hours" ? [] : on(rows.breaks, weekday),
  });
  if (keep === "mine") return { opened: stored, mine: week, edit: NO_EDIT };
  const lost = (weekday: number, part: "hours" | "break") => clashes.some((clash) => clash.weekday === weekday && (clash.part === "day" || clash.part === part));
  return {
    opened: stored, edit: NO_EDIT,
    mine: {
      workingHours: [...week.workingHours.filter((row) => !lost(row.weekday, "hours")), ...clashes.flatMap(({ theirs, weekday, part }) => of(theirs, weekday, part).workingHours)],
      breaks: [...week.breaks.filter((row) => !lost(row.weekday, "break")), ...clashes.flatMap(({ theirs, weekday, part }) => of(theirs, weekday, part).breaks)],
    },
  };
}
