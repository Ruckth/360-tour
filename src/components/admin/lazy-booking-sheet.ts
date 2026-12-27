import { lazySheet } from "@/components/admin/lazy-sheet";

/** The stay sheet where it is only sometimes opened (Hotel itself loads it with the page). */
export const LazyBookingSheet = lazySheet(() => import("@/components/admin/BookingSheet").then((m) => m.BookingSheet));
