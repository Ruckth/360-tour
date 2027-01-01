import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { addDays } from "convex/shared/dates";
import { planWorking, type Range } from "convex/shared/schedule";
import { timeUse } from "convex/shared/timeUse";
import { resortDateTime } from "convex/shared/time";
import { HowTo } from "@/components/admin/how-to/HowTo";
import { StaffRosterView } from "@/components/admin/StaffRosterView";
import { answer, createFakeConvex, write } from "../engine/fake-convex";
import type { SceneMaker } from "./scene";

/** Staff › Roster in the week of the frame's clock: two people on their usual hours, one of them with a booking. */
type Week = FunctionReturnType<typeof api.services.roster.getWeek>;
const MONDAY = "2026-12-21", FRIDAY = "2026-12-25";

function Roster() {
  return (
    <div className="mx-auto grid w-full max-w-6xl grid-cols-[minmax(0,1fr)] gap-3 px-4 py-4 sm:px-6 sm:py-6">
      {/* As on the real page. In the frame this is nothing: no guide inside a guide. */}
      <div className="flex justify-end empty:hidden"><HowTo page="/admin/staff/roster" /></div>
      <StaffRosterView />
    </div>
  );
}

export const staffRoster: SceneMaker = () => {
  const staff: Week["staff"] = [
    { _id: "gstaff-mali" as Id<"staff">, name: "Mali", role: "Therapist", color: "#0f766e", avatarUrl: undefined },
    { _id: "gstaff-narin" as Id<"staff">, name: "Narin", role: "Therapist", color: "#b45309", avatarUrl: undefined },
  ];
  const dates = Array.from({ length: 7 }, (_, day) => addDays(MONDAY, day));
  let cells: Week["cells"] = staff.flatMap((person) => dates.map((date) => ({
    staffId: person._id, date, shifts: [{ start: "09:00", end: "17:00" }], breaks: [{ start: "12:00", end: "13:00", label: "Lunch" }], note: null,
    override: false, patternHistoryKnown: true, patternKnownFrom: "2026-01-01",
    appointments: person.name === "Narin" && date === FRIDAY ? 1 : 0, timeOff: [],
  })));
  let lastBatch: Week["lastBatch"] = null;
  /** Each one's booked and free time, counted from the cells as the server does. */
  const time = (): Week["time"] => staff.map((person) => {
    const theirs = cells.filter((cell) => cell.staffId === person._id);
    const at = (date: string, rows: readonly { start: string; end: string }[]) => rows.map(({ start, end }): Range => [resortDateTime(date, start), resortDateTime(date, end)]);
    const booked = theirs.filter((cell) => cell.appointments).map(({ date }) => ({ start: resortDateTime(date, "15:00"), end: resortDateTime(date, "16:00"), blockedUntil: resortDateTime(date, "16:15") }));
    return { staffId: person._id, ...timeUse([resortDateTime(MONDAY, "00:00"), resortDateTime(addDays(MONDAY, 7), "00:00")], theirs.flatMap(({ date, shifts, breaks }) => planWorking(date, { shifts, breaks })), theirs.flatMap((cell) => at(cell.date, cell.breaks)), booked) };
  });
  const client = createFakeConvex([
    answer(api.services.roster.getWeek)(() => ({ dates, staff, cells, lastBatch, time: time() })),
    answer(api.services.admin.listStaff)(() => []),
    answer(api.services.cover.needsCover)(() => ({ rows: [], more: false })),
  ], [
    write(api.services.roster.applyCells)(({ cells: chosen, shifts, breaks }) => {
      const hit = (cell: Week["cells"][number]) => chosen.some(({ staffId, date }) => staffId === cell.staffId && date === cell.date);
      // The booking is at 15:00: hours that leave it out are refused, as the server does.
      const orphaned = cells.filter((cell) => hit(cell) && cell.appointments && !shifts.some(({ start, end }) => start <= "15:00" && end >= "16:00"));
      if (orphaned.length) return {
        ok: false as const,
        conflicts: orphaned.map(({ staffId, date }) => ({
          staffId, staffName: staff.find(({ _id }) => _id === staffId)!.name, date, appointmentId: "gappointment-1" as Id<"appointments">,
          start: resortDateTime(date, "15:00"), end: resortDateTime(date, "16:00"), guestName: "Sample guest", confirmationCode: "GB-1001", serviceName: "Thai massage",
        })),
      };
      cells = cells.map((cell) => hit(cell) ? { ...cell, shifts, breaks, override: true } : cell);
      const label = shifts.length ? `Set ${shifts.map(({ start, end }) => `${start}–${end}`).join(", ")} on ${chosen.length} cell` : `Set ${chosen.length} cell to off`;
      lastBatch = { batchId: "gbatch-1" as Id<"rosterBatches">, label, createdAt: Date.now(), status: "done", running: false, undoing: false };
      return { ok: true as const, batchId: lastBatch.batchId, changed: chosen.length, warnings: [], skipped: [] };
    }),
  ]);
  return { client, role: "manager", start: "/admin/staff/roster", pages: { "/admin/staff/roster": <Roster /> } };
};
