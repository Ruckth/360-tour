type Answer = { status: number; headers: Record<string, string>; body: string };
const toBase64 = async (body: Blob) => btoa(Array.from(new Uint8Array(await body.arrayBuffer()), (byte) => String.fromCharCode(byte)).join(""));
/**
 * The site's /api/customer-file, answered by the fixture database. `window.__fileRequests` lists what was
 * asked; set `window.__filesOffline` to lose the connection.
 */
export function serveCustomerFiles(call: <T>(method: string, ...args: unknown[]) => Promise<T>, refresh: () => Promise<void>) {
  const real = window.fetch.bind(window);
  const log: string[] = [];
  Object.assign(window, { __fileRequests: log });
  // Re-reads take turns: two overlapping ones could keep the older answer.
  let reading: Promise<unknown> = Promise.resolve();
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    const match = /^\/api\/customer-file\/([^/]+)$/.exec(url.pathname);
    if (!match) return real(input, init);
    if ((window as unknown as { __filesOffline?: boolean }).__filesOffline) throw new TypeError("Failed to fetch");
    const method = init?.method ?? "GET";
    log.push(`${method} ${url.pathname}${url.search}`);
    const request = {
      method, query: method === "GET" ? `?id=${match[1]}&size=${url.searchParams.get("size") ?? "full"}` : "",
      headers: Object.fromEntries(new Headers(init?.headers)), body: init?.body ? await toBase64(init.body as Blob) : null,
    };
    const answer = await call<Answer>("customerFile", request);
    // An upload changes what the lists answer, as the live queries would notice.
    if (method === "POST") await (reading = reading.then(refresh, refresh));
    return new Response(Uint8Array.from(atob(answer.body), (char) => char.charCodeAt(0)), { status: answer.status, headers: answer.headers });
  };
}
