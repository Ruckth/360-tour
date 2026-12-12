/*
 * The layout suite's fixture mode, imported by fixture pages. With ?layout the page loads the
 * app's own web fonts (start.css) and fixtures that read `layoutMode` switch to their long data
 * (long-data.ts). The same fonts alone don't make text measure the same on macOS and Linux:
 * Linux Chromium hints glyphs to whole pixels by default, so layout.spec.ts also launches with
 * --font-render-hinting=none. Thai has no web font and falls back to system fonts on both.
 */
export const layoutMode = new URLSearchParams(location.search).has("layout");
if (layoutMode) await import("@/start-app/start.css");
