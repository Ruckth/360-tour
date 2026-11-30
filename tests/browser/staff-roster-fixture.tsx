import { addDays } from "convex/shared/dates";
import type { Id } from "convex/_generated/dataModel";
import { createRoot } from "react-dom/client";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { StaffRosterView } from "@/components/admin/StaffRosterView";
import { registerFixtureFunctions } from "./convex-mock";
import "@/app.css";

/*
 * Settings › Staff › Roster on fixture data, inside the staff page's padding. Query parameters:
 *   date=YYYY-MM-DD   the week to open (the roster's own deep link), e.g. a week of two-digit days
 *   longName=1        the first therapist has a very long name
 */
const params = new URLSearchParams(location.search);
const STAFF = [
  params.has("longName") ? "Siriwan Charoenkiatkul-Wongsakul na Ayutthaya" : "Siriwan",
  "Nok",
  "Ploy",
].map((name, index) => ({ _id: `fxstaff-${index}` as Id<"staff">, name, role: "Therapist", color: "teal", avatarUrl: undefined }));

registerFixtureFunctions({
  queries: {
    "services/roster:getWeek": (args) => {
      const { weekStart } = args as { weekStart: string };
      const dates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
      const cells = STAFF.flatMap((person) => dates.map((date) => ({
        staffId: person._id, date, shifts: [{ start: "09:00", end: "17:00" }], breaks: [], note: null,
        override: false, patternHistoryKnown: true, patternKnownFrom: null, appointments: 0, timeOff: [],
      })));
      return { dates, staff: STAFF, cells, lastBatch: null };
    },
    "services/admin:listStaff": () => [],
  },
});

createRoot(document.getElementById("root")!).render(
  <ConfirmProvider>
    <div className="mx-auto min-h-dvh w-full max-w-7xl bg-background px-4 py-4 text-foreground sm:px-6" data-fixture-ready="">
      <StaffRosterView />
    </div>
  </ConfirmProvider>,
);
