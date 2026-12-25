/**
 * /api/customer-file: passes the signed-in person's own token on to the Convex HTTP action, which decides
 * every time. Same-origin, never cached, and every refusal looks the same. Nothing is logged.
 */
const PRIVATE = {
  "cache-control": "private, no-store", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin",
  "content-security-policy": "default-src 'none'; sandbox",
};
/** The only reasons a refused upload gives the page. */
const REASONS = ["type", "location", "damaged", "size", "active", "unavailable"];
const gone = (status = 404) => Response.json({ error: "unavailable" }, { status, headers: PRIVATE });
/** The file and its thumbnail (shared/customerFiles). */
const MAX_BODY = 4_200_000;

function siteUrl(): string | undefined {
  const site = process.env.NEXT_PUBLIC_CONVEX_SITE_URL ?? process.env.VITE_CONVEX_SITE_URL;
  if (site) return site;
  const cloud = process.env.NEXT_PUBLIC_CONVEX_URL ?? process.env.PUBLIC_CONVEX_URL;
  return cloud?.endsWith(".convex.cloud") ? cloud.replace(/\.convex\.cloud$/, ".convex.site") : undefined;
}

async function forward(request: Request, init: RequestInit & { headers: Record<string, string> }, query: string): Promise<Response> {
  const authorization = request.headers.get("authorization");
  if (!authorization?.startsWith("Bearer ")) return gone();
  const base = siteUrl();
  if (!base) return gone(503);
  try {
    const answer = await fetch(`${base.replace(/\/+$/, "")}/customer-file${query}`, {
      ...init, headers: { ...init.headers, authorization }, redirect: "error", signal: AbortSignal.timeout(30_000),
    });
    // An error body from Convex is never passed on.
    if (answer.status >= 500) return gone(502);
    if (!answer.ok) {
      const { error } = await answer.json().catch(() => ({})) as { error?: string };
      return Response.json({ error: REASONS.includes(error ?? "") ? error : "unavailable" }, { status: answer.status, headers: PRIVATE });
    }
    const headers: Record<string, string> = { ...PRIVATE };
    for (const name of ["content-type", "content-disposition", "content-security-policy"]) {
      const value = answer.headers.get(name);
      if (value) headers[name] = value;
    }
    return new Response(answer.body, { status: answer.status, headers });
  } catch {
    return gone(502);
  }
}

export function readCustomerFile(request: Request, fileId: string) {
  const size = new URL(request.url).searchParams.get("size") === "thumb" ? "thumb" : "full";
  return forward(request, { method: "GET", headers: {} }, `?${new URLSearchParams({ id: fileId, size })}`);
}

export async function sendCustomerFile(request: Request) {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return Response.json({ error: "size" }, { status: 413, headers: PRIVATE });
  const body = await request.arrayBuffer();
  if (body.byteLength > MAX_BODY) return Response.json({ error: "size" }, { status: 413, headers: PRIVATE });
  return forward(request, {
    method: "POST", body,
    headers: {
      "content-type": "application/octet-stream",
      "x-upload-ticket": request.headers.get("x-upload-ticket") ?? "",
      "x-file-size": request.headers.get("x-file-size") ?? "",
    },
  }, "");
}
