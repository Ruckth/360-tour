import { act as reactAct } from "react";
const pending = new Set<Promise<unknown>>();
// Taken before a test fakes the timers.
const nextTask = setImmediate;
export function track<T>(promise: Promise<T>): Promise<T> {
  pending.add(promise);
  void promise.finally(() => pending.delete(promise)).catch(() => undefined);
  return promise;
}
/** Await real backend reads after React commits effects, without advancing business time. */
export async function act(callback: () => unknown | Promise<unknown>) {
  await reactAct(async () => {
    await callback();
  });
  while (pending.size)
    await reactAct(async () => {
      await Promise.allSettled([...pending]);
      // As with the real client, whoever waited for the write hears of it before React draws what it changed.
      await new Promise((resolve) => nextTask(resolve));
    });
}

export function gateResponse<A extends unknown[], T>(
  write: (...args: A) => Promise<T>,
) {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    release,
    write: async (...args: A) => {
      await wait;
      return write(...args);
    },
  };
}
