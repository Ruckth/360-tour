/*
 * The layout suite's fixture mode, imported by fixture pages. With ?layout the page loads the
 * app's own web fonts (start.css), so text measures the same on macOS and the Linux CI runners,
 * and fixtures that read `layoutMode` switch to their long data (long-data.ts).
 */
export const layoutMode = new URLSearchParams(location.search).has("layout");
if (layoutMode) await import("@/start-app/start.css");
