/** Motion shared by every place a task can be finished, so completing feels the same everywhere. */

export const EASE_CSS = "cubic-bezier(0.23, 1, 0.32, 1)";

function reduced(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, reduced() ? 0 : ms));
}

/**
 * A finished task fades, softens and folds away, so the list closes over the gap instead of
 * jumping. `gap` is the flex/grid gap after the element, folded in with it.
 */
export async function dissolve(el: HTMLElement | null, gap = 0): Promise<void> {
  if (!el || reduced()) return;
  const h = el.getBoundingClientRect().height;
  const anim = el.animate(
    [
      { opacity: 1, filter: "blur(0px)", transform: "translateY(0)", height: `${h}px`, marginBottom: "0px", overflow: "hidden" },
      { opacity: 0, filter: "blur(3px)", transform: "translateY(-3px)", height: `${h}px`, marginBottom: "0px", overflow: "hidden", offset: 0.5 },
      { opacity: 0, filter: "blur(3px)", transform: "translateY(-3px)", height: "0px", paddingTop: "0px", paddingBottom: "0px", marginBottom: `${-gap}px`, overflow: "hidden" },
    ],
    { duration: 440, easing: EASE_CSS, fill: "forwards" },
  );
  await anim.finished.catch(() => undefined);
}

/** Where a task lands after a move: it settles in rather than appearing. */
export function settle(el: HTMLElement | null): void {
  if (!el) return;
  // A row that folded away and came back is the same DOM node: drop the folded end state first.
  for (const a of el.getAnimations()) a.cancel();
  if (reduced()) return;
  el.animate(
    [
      { opacity: 0.35, transform: "translateY(4px) scale(0.985)" },
      { opacity: 1, transform: "none" },
    ],
    { duration: 260, easing: EASE_CSS },
  );
}
