import { v } from 'convex/values';

const HOUR = 60 * 60_000;
/** When a guest wants to come, in hours of the resort's day. */
export const TIMES = {
  any: { label: 'Any time', from: 0, to: 24 },
  before12: { label: 'Before 12:00', from: 0, to: 12 },
  after12: { label: 'After 12:00', from: 12, to: 24 },
  after15: { label: 'After 15:00', from: 15, to: 24 },
  after17: { label: 'After 17:00', from: 17, to: 24 },
} as const;
export type TimeWish = keyof typeof TIMES;
/** Whether a massage may start then, on the day that begins at `midnight`. */
export const comesAt = (start: number, midnight: number, { from, to }: { from: number; to: number }) =>
  start >= midnight + from * HOUR && (to >= 24 || start < midnight + to * HOUR);
/** Left out means any time. */
export const timeWishValidator = v.union(v.literal('before12'), v.literal('after12'), v.literal('after15'), v.literal('after17'));
