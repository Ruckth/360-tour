/**
 * Code that is fetched late, such as a card or the camera: a failed fetch is tried once more by itself. A
 * browser keeps a failed download for as long as the page lives, so asking again uses a new address, and
 * nothing is asked while the device says it is offline, so there is nothing to keep.
 */
export class PartNotLoaded extends Error {}

export const offline = () => typeof navigator !== "undefined" && navigator.onLine === false;

let again = 0;
/** The same file under an address the browser hasn't tried; where the address can't be told, the same one. */
function anew<Module>(load: () => Promise<Module>): Promise<Module> {
  // What a build writes for `() => import("./part")`. One with `.then` after it names things differently.
  const file = /import\(\s*[`"']([^`"']+\.js)[`"']\s*\)(?!\s*\.then)/.exec(String(load))?.[1];
  if (!file) return load();
  const here = import.meta.url;
  return import(/* @vite-ignore */ `${new URL(file, here).href}?again=${++again}`) as Promise<Module>;
}

export async function loadPart<Module>(load: () => Promise<Module>, pause = 400): Promise<Module> {
  if (offline()) throw new PartNotLoaded();
  try {
    return await load();
  } catch {
    await new Promise((resolve) => setTimeout(resolve, pause));
    try { return await anew(load); } catch (cause) { throw new PartNotLoaded("This part didn't load.", { cause }); }
  }
}
