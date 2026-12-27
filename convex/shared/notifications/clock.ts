import { RESORT_OFFSET_MS } from '../time';
import { HOUR, type Zone } from './rules';
import { zoneOffset } from './zones';

/** An instant on the resort's clock, as the timing rules read it, and back. */
export const resortClock = (instant: number) => instant + RESORT_OFFSET_MS;
export const fromResortClock = (clock: number) => clock - RESORT_OFFSET_MS;

/** The clock of someone in `zone`, against the resort's; the resort's own when it isn't known. */
export const zoneAhead = (zone: string | undefined): Zone => zone ? (clock) => (zoneOffset(zone, fromResortClock(clock)) * 60_000 - RESORT_OFFSET_MS) / HOUR : 0;
