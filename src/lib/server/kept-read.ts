/** How long the first page from a new server waits; after that it goes out without the value. */
const FIRST_WAIT_MS = 700;

/**
 * A public read kept in this server process for the first HTML, so a page never waits for it twice: an
 * old copy answers while a new one is read behind it. With `waitWhenOld` the new one is waited for, and the
 * old copy answers only if it can't be had in time. `read` answers null when it failed.
 */
export function keptRead<T>(read: () => Promise<T | null>, freshMs = 60_000, waitWhenOld = false) {
  let saved: { at: number; value: T } | undefined;
  let reading: Promise<T | null> | undefined;
  const refresh = () =>
    (reading ??= read()
      .then((value) => {
        if (value !== null) saved = { at: Date.now(), value };
        return value;
      })
      .catch(() => null)
      .finally(() => { reading = undefined; }));
  const inTime = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([refresh(), new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), FIRST_WAIT_MS); })]);
    } finally {
      clearTimeout(timer);
    }
  };
  return async (): Promise<T | null> => {
    if (!saved) return inTime();
    if (Date.now() - saved.at < freshMs) return saved.value;
    if (waitWhenOld) return (await inTime()) ?? saved.value;
    void refresh();
    return saved.value;
  };
}
