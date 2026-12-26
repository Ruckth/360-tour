/** The frame's own page (scripts/guide-stage.ts). What stands after # tells it which files to fetch at once. */
export const frameAddress = (wants: (string | false | undefined)[]) => `/guide-stage/index.html#${wants.filter(Boolean).join()}`;

const asked = new Set<string>();
/** Whether most of a guide's files are in the browser's store already: fetched ahead, or by a guide that has opened. */
export const store = { full: false };
/**
 * Fetches a guide's files before they are needed: while Ask AI is thinking, or the pointer is on the button. Without a
 * guide it fetches what most of them share, and the way to the page they start with. Not on a finger's press: there it would hold up the words. A locked,
 * hidden frame does it, so the browser keeps them where the real one looks. Nothing runs in it. The admin is in
 * English; another language's texts come when the guide opens.
 */
export function warmFrame(guide?: string) {
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
  if (asked.has(guide ?? "") || connection?.saveData) return;
  asked.add(guide ?? "");
  const frame = document.createElement("iframe");
  Object.assign(frame, { hidden: true, src: frameAddress([...(guide ? [guide] : ["shared", "way"]), "en", "warm"]) });
  frame.setAttribute("sandbox", "allow-scripts");
  document.body.append(frame);
  // It says when everything has come. Cut off before that (no connection), the next chance tries again.
  const end = (came: boolean) => { clearTimeout(timer); removeEventListener("message", hear); frame.remove(); if (came) store.full = true; else asked.delete(guide ?? ""); };
  const hear = ({ source, data }: MessageEvent<{ type?: string } | null>) => { if (source === frame.contentWindow && data?.type === "warm") end(true); };
  const timer = setTimeout(() => end(false), 30_000);
  addEventListener("message", hear);
}
