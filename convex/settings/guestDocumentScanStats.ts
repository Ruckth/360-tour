import { ConvexError, v } from "convex/values";
import { canAccessGuestRegistration, deskCustomerMutation, staffQuery } from "../auth/model";
import { accumulateScanEvent, scanCountsValidator, scanDeviceValidator, scanEventValidator } from "../shared/guestDocumentScanMetrics";
import { intakeDocumentTypeValidator } from "../shared/intakeRules";
import { DAY_MS, RESORT_OFFSET_MS } from "../shared/time";
import { resolvePropertyIntake } from "./intakeProfileStore";

const PROPERTY = { propertyId: v.id("properties") };
const WINDOW_DAYS = 30;

function resortDayNumber(now: number) {
  return Math.floor((now + RESORT_OFFSET_MS) / DAY_MS);
}

function dayLabel(dayNumber: number) {
  return new Date(dayNumber * DAY_MS).toISOString().slice(0, 10);
}

export const record = deskCustomerMutation({
  capability: "guestRegistration",
  permission: "ids",
  args: { ...PROPERTY, document: intakeDocumentTypeValidator, device: scanDeviceValidator, event: scanEventValidator },
  returns: v.null(),
  handler: async (ctx, { propertyId, document, device, event }) => {
    if (!await canAccessGuestRegistration(ctx, ctx.staff, propertyId)) throw new ConvexError("Guest register unavailable for this villa.");
    const profile = await resolvePropertyIntake(ctx, propertyId);
    if (!profile.enabled || !profile.scanner.enabled || !profile.scanner.documents.includes(document)) {
      throw new ConvexError("Document reading is disabled for this villa.");
    }
    if (event.type === "attempt" && (event.corrections.length > 4 ||
      new Set(event.corrections).size !== event.corrections.length ||
      (event.outcome !== "applied" && event.corrections.length > 0) ||
      event.corrections.some((key) => !profile.fields.some((field) => field.key === key)))) {
      throw new ConvexError("Invalid scan metrics.");
    }
    const dayNumber = resortDayNumber(Date.now());
    const day = dayLabel(dayNumber);
    const slot = dayNumber % WINDOW_DAYS;
    const record = await ctx.db.query("guestDocumentScanDaily").withIndex("by_propertyId_and_slot_and_document_and_device",
      (q) => q.eq("propertyId", propertyId).eq("slot", slot).eq("document", document).eq("device", device)).unique();
    const counts = accumulateScanEvent(record?.day === day ? record.counts : undefined, event);
    if (record) await ctx.db.patch(record._id, { day, counts });
    else await ctx.db.insert("guestDocumentScanDaily", { propertyId, document, device, day, slot, counts });
    return null;
  },
});

export const recent = staffQuery({
  capability: "manageTeam",
  args: PROPERTY,
  returns: v.array(v.object({ day: v.string(), document: intakeDocumentTypeValidator, device: scanDeviceValidator, counts: scanCountsValidator })),
  handler: async (ctx, { propertyId }) => {
    if (!await ctx.db.get(propertyId)) return [];
    // eslint-disable-next-line convex-queries/no-clock -- report for the days up to when it was opened
    const oldest = dayLabel(resortDayNumber(Date.now()) - WINDOW_DAYS + 1);
    const rows = await ctx.db.query("guestDocumentScanDaily").withIndex("by_propertyId_and_slot_and_document_and_device",
      (q) => q.eq("propertyId", propertyId)).take(WINDOW_DAYS * 4);
    return rows.filter(({ day }) => day >= oldest).sort((a, b) => b.day.localeCompare(a.day))
      .map(({ day, document, device, counts }) => ({ day, document, device, counts }));
  },
});
