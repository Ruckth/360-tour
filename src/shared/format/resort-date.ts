import { RESORT_OFFSET_MS, RESORT_TIME_ZONE } from "convex/shared/time";

/*
 * The library's date in a time zone (`TZDate`) asks the browser's calendar tables for the zone's offset each time one is
 * made or changed: a third of the time a busy calendar takes to draw. Bangkok's offset never changes, so this is the
 * same date with the offset written down. date-fns reads and returns it as it does a `TZDate`.
 */

/** Shared by every reading and change below, which never overlap: the resort's clock as if it were UTC. */
const clock = new Date(0);

export class ResortDate extends Date {
  #clock() {
    clock.setTime(this.getTime() + RESORT_OFFSET_MS);
    return clock;
  }
  #keep() {
    return this.setTime(clock.getTime() - RESORT_OFFSET_MS);
  }
  #zoned(options?: Intl.DateTimeFormatOptions) {
    return { ...options, timeZone: options?.timeZone || RESORT_TIME_ZONE };
  }

  getFullYear() { return this.#clock().getUTCFullYear(); }
  getMonth() { return this.#clock().getUTCMonth(); }
  getDate() { return this.#clock().getUTCDate(); }
  getDay() { return this.#clock().getUTCDay(); }
  getHours() { return this.#clock().getUTCHours(); }
  getMinutes() { return this.#clock().getUTCMinutes(); }
  getSeconds() { return this.#clock().getUTCSeconds(); }
  getMilliseconds() { return this.#clock().getUTCMilliseconds(); }
  getTimezoneOffset() { return -RESORT_OFFSET_MS / 60_000; }

  setFullYear(...args: [year: number, month?: number, day?: number]) { this.#clock().setUTCFullYear(...args as [number]); return this.#keep(); }
  setMonth(...args: [month: number, day?: number]) { this.#clock().setUTCMonth(...args as [number]); return this.#keep(); }
  setDate(day: number) { this.#clock().setUTCDate(day); return this.#keep(); }
  setHours(...args: [hours: number, min?: number, sec?: number, ms?: number]) { this.#clock().setUTCHours(...args as [number]); return this.#keep(); }
  setMinutes(...args: [min: number, sec?: number, ms?: number]) { this.#clock().setUTCMinutes(...args as [number]); return this.#keep(); }
  setSeconds(...args: [sec: number, ms?: number]) { this.#clock().setUTCSeconds(...args as [number]); return this.#keep(); }
  setMilliseconds(ms: number) { this.#clock().setUTCMilliseconds(ms); return this.#keep(); }

  toISOString() { return `${this.#clock().toISOString().slice(0, -1)}+07:00`; }
  toDateString() {
    const [day, date, month, year] = this.#clock().toUTCString().split(" ");
    return `${day?.slice(0, -1)} ${month} ${date} ${year}`;
  }
  toTimeString() { return `${this.#clock().toUTCString().split(" ")[4]} GMT+0700 (Indochina Time)`; }
  toString() { return `${this.toDateString()} ${this.toTimeString()}`; }
  toLocaleString(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) { return super.toLocaleString(locales, this.#zoned(options)); }
  toLocaleDateString(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) { return super.toLocaleDateString(locales, this.#zoned(options)); }
  toLocaleTimeString(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) { return super.toLocaleTimeString(locales, this.#zoned(options)); }

  /** How date-fns makes a date like this one, and what its `in` option takes (`resortDate`). */
  [Symbol.for("constructDateFrom")](value: Date | number | string) { return resortDate(value); }
}

export const resortDate = (value: Date | number | string) => new ResortDate(+new Date(value));
