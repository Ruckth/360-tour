import { useLayoutEffect, useRef } from "react";

/** A card's slot draws nothing when it holds no element, or is a card with nothing in it that is hidden. */
export const drawsNothing = (slot: Element) => {
  const { display } = getComputedStyle(slot);
  return display === "none" || (display === "contents" && !slot.childElementCount);
};

/**
 * For a grid of card columns: marks each column in which nothing is drawn with `data-blank`, so the other
 * can take the width. CSS alone can't tell, as a slot is there even when its card draws nothing. Looked at
 * before each paint that changes it, so nothing jumps.
 */
export function useBlankColumns() {
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = grid.current!;
    const look = () => { for (const column of node.children) column.toggleAttribute("data-blank", [...column.children].every(drawsNothing)); };
    look();
    const observer = new MutationObserver(look);
    observer.observe(node, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "data-empty-card"] });
    return () => observer.disconnect();
  });
  return grid;
}
