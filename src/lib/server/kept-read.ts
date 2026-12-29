/** How long the first page from a new server waits; after that it goes out without the value. */
const FIRST_WAIT_MS = 700;

/**
 * A public read kept in this server process for the first HTML, so a page never waits for it twice: an
 * old copy answers while a new one is read behind it. `read` answers null when it failed.
 */
export function keptRead<T>(read: () => Promise<T | null>, freshMs = 60_000) {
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
  return async (): Promise<T | null> => {
    if (saved) {
      if (Date.now() - saved.at >= freshMs) void refresh();
      return saved.value;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([refresh(), new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), FIRST_WAIT_MS); })]);
    } finally {
      clearTimeout(timer);
    }
  };
}
