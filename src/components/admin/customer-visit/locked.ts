/**
 * For a form (or what is around its fields) while it saves: `<form {...lockedWhile(busy)}>`. What is typed or tapped
 * by then isn't in what was sent, and goes with the form when the answer comes, so nothing more is taken.
 */
export const lockedWhile = (saving: boolean) => ({ inert: saving, "data-locked": saving || undefined });

/** Whoever goes on typing then types on the page: no letter is a shortcut meanwhile. */
export const isLocked = () => document.querySelector("[data-locked]") !== null;
