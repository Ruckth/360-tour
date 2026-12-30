import { lazySheet } from "@/components/admin/lazy-sheet";

/** The stay sheet where it is only sometimes opened (Hotel warms up its own: hotel-dialogs.ts). */
export const LazyBookingSheet = lazySheet(() => import("@/components/admin/BookingSheet").then((m) => m.BookingSheet));
