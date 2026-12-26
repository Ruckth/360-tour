// Builds the guides' frame and serves it as the app does: same files, same headers. Under /admin/ is the app's side of
// it (host/). node tests/guides/serve.ts <port>
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { buildGuideStage, buildOutsideApp, GUIDE_STAGE, setGuideStageHeaders } from "../../scripts/guide-stage.ts";

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".webp": "image/webp" };
const port = Number(process.argv[2]), directory = join(process.cwd(), `node_modules/.cache/360-tour/guide-stage-${port}`);
const HOST = "/host/", hostDirectory = `${directory}-host`;
await Promise.all([buildGuideStage(directory), buildOutsideApp("tests/guides/host", HOST, hostDirectory)]);

/** What each visitor was really sent, so a test can tell a file from the browser's own store. */
const sent = new Map<string, string[]>();
const server = createServer((request, response) => {
  const visitor = request.headers["user-agent"] ?? "";
  const path = new URL(request.url ?? "/", "http://guides.invalid").pathname;
  if (path === "/sent") { response.end(JSON.stringify(sent.get(visitor) ?? [])); return; }
  if (path === "/") { response.setHeader("content-type", TYPES[".html"]!); response.end("<!doctype html><title>Guides</title><body style='margin:0'></body>"); return; }
  try {
    const file = path.startsWith("/admin/") ? join(hostDirectory, "index.html") : path.startsWith(HOST) ? join(hostDirectory, path.slice(HOST.length))
      : path.startsWith(GUIDE_STAGE) ? join(directory, path.slice(GUIDE_STAGE.length)) : "";
    if (!file || path.includes("..")) throw new Error("Not a guide file");
    const body = readFileSync(file);
    if (path.startsWith(GUIDE_STAGE)) setGuideStageHeaders(path, response);
    response.setHeader("content-type", TYPES[extname(file)] ?? "application/octet-stream");
    sent.set(visitor, [...(sent.get(visitor) ?? []), path]);
    response.end(body);
  } catch { response.statusCode = 404; response.end(); }
});
server.listen(port, "127.0.0.1");
process.on("SIGTERM", () => { server.close(); process.exit(0); });
