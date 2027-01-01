import type { Doc, Id } from "convex/_generated/dataModel";
import { api } from "convex/_generated/api";
import { resortDateTime } from "convex/shared/time";
import { AdminStaffServicesManager } from "@/components/admin/AdminStaffServicesManager";
import { HowTo } from "@/components/admin/how-to/HowTo";
import { answer, createFakeConvex, write } from "../engine/fake-convex";
import { daysAgo } from "../sample/resort";
import type { SceneMaker } from "./scene";

/** Staff › Therapists as a manager sees it: two people, one of them with a booking this afternoon. */
const person = (name: string, color: string): Doc<"staff"> => ({
  _id: `gstaff-${name.toLowerCase()}` as Id<"staff">, _creationTime: daysAgo(200), name, role: "Therapist", color, status: "active",
  workingHours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: "09:00", end: "17:00" })), breaks: [], createdAt: daysAgo(200), updatedAt: daysAgo(30),
});

function Therapists() {
  return (
    <div className="mx-auto grid w-full max-w-6xl grid-cols-[minmax(0,1fr)] gap-3 px-4 py-4 sm:px-6 sm:py-6">
      {/* As on the real page. In the frame this is nothing: no guide inside a guide. */}
      <div className="flex justify-end empty:hidden"><HowTo page="/admin/staff/staff" /></div>
      <AdminStaffServicesManager section="staff" />
    </div>
  );
}

export const staffTimeOff: SceneMaker = () => {
  const staff = [person("Mali", "#0f766e"), person("Narin", "#b45309")];
  const client = createFakeConvex([
    answer(api.services.admin.listStaff)(() => staff),
    answer(api.services.admin.listServices)(() => []),
    answer(api.services.cover.coverPlan)(() => ({ more: false, rows: [{
      appointmentId: "gappointment-1" as Id<"appointments">, revision: 1, staffId: "gstaff-narin" as Id<"staff">, start: resortDateTime("2026-12-25", "15:00"), until: resortDateTime("2026-12-25", "16:00"),
      guestName: "Sample guest", service: "Thai massage", minutes: 60, togetherId: undefined, gives: "gstaff-mali" as Id<"staff">, could: ["gstaff-mali" as Id<"staff">], asked: false, paying: false, phone: undefined,
    }] })),
  ], [
    write(api.services.commands.addTimeOff.addTimeOff)(({ staffIds = [] }) => staffIds.map((staffId) => {
      const { name } = staff.find(({ _id }) => _id === staffId)!;
      // Narin's massage at 15:00 now needs somebody else, as the server would report it.
      return { staffId, name, timeOffId: `gtimeoff-${name}` as Id<"staffTimeOff">, conflicts: name === "Narin" ? [{ appointmentId: "gappointment-1" as Id<"appointments">, start: resortDateTime("2026-12-25", "15:00") }] : [] };
    })),
  ]);
  return { client, role: "manager", start: "/admin/staff/staff", pages: { "/admin/staff/staff": <Therapists /> } };
};
