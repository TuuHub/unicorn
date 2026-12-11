"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Drag on Pointer Events, written for Safari as much as for Chrome.
 *
 * - A mouse or pen lifts after a short pull, so a click stays a click.
 * - A finger lifts after a short press, so a swipe still scrolls the page. Once lifted, the
 *   element's own non-passive `touchmove` listener stops the page from panning. iOS only honours
 *   that when the listener is on the element the touch started on, before the touch starts,
 *   which is why it is attached up front and not when the drag begins.
 * - Text selection, the iOS callout, the long-press context menu and the browser's own HTML5
 *   drag are all suppressed for the gesture; each of them cancels a pointer drag in Safari.
 * - Near the top or bottom edge of the scroller the page scrolls by itself, so a drop target
 *   off screen (stacked columns on a phone) is still reachable.
 * - Escape, a lost window focus or a `pointercancel` cancel the drag.
 */

export interface DragPoint {
  x: number;
  y: number;
}

export interface DragLift extends DragPoint {
  /** Where the press started, to keep the grabbed point under the pointer. */
  originX: number;
  originY: number;
  pointerType: string;
  element: HTMLElement;
}

export interface DragHandlers {
  /** The press turned into a drag. */
  onLift: (lift: DragLift) => void;
  /** The pointer moved, or the page scrolled under it. */
  onMove: (point: DragPoint) => void;
  /** Released while lifted. */
  onDrop: (point: DragPoint) => void;
  /** Escape, pointercancel or focus loss while lifted. */
  onCancel: () => void;
  /** A touch press is being held and will lift if it stays still (true), or let go (false). */
  onArm?: (armed: boolean) => void;
}

export interface DragOptions {
  disabled?: boolean;
  /** Pixels a mouse or pen moves before the drag starts. */
  distance?: number;
  /** Milliseconds a finger holds still before the drag starts. */
  touchDelay?: number;
  /** Pixels a finger may wander during that hold; more is a scroll. */
  touchTolerance?: number;
  /** Presses that start on these never drag: the element's own buttons and links. */
  ignore?: string;
}

const EDGE = 56;
const MAX_SPEED = 18;

function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) return node;
  }
  return null;
}

export function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Makes an element draggable: pass the returned ref to it. Handlers may change every render; the
 * latest are used. The element may mount later (a handle that only exists while editing).
 */
export function usePointerDrag<T extends HTMLElement>(handlers: DragHandlers, options: DragOptions = {}): (node: T | null) => void {
  const latest = useRef({ handlers, options });
  latest.current = { handlers, options };
  const [el, setEl] = useState<T | null>(null);
  const ref = useCallback((node: T | null) => setEl(node), []);

  useEffect(() => {
    if (!el) return;

    let pointerId: number | null = null;
    let pointerType = "mouse";
    let start: DragPoint = { x: 0, y: 0 };
    let last: DragPoint = { x: 0, y: 0 };
    let lifted = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let frame = 0;
    let scroller: HTMLElement | null = null;
    // A drag ends with a click on the element in most browsers; it must not open anything.
    let swallowClick = false;

    const opts = () => latest.current.options;
    const on = () => latest.current.handlers;

    const autoScroll = () => {
      frame = 0;
      if (!lifted) return;
      const top = scroller ? Math.max(0, scroller.getBoundingClientRect().top) : 0;
      const bottom = scroller ? Math.min(window.innerHeight, scroller.getBoundingClientRect().bottom) : window.innerHeight;
      let speed = 0;
      if (last.y < top + EDGE) speed = -MAX_SPEED * Math.min(1, (top + EDGE - last.y) / EDGE);
      else if (last.y > bottom - EDGE) speed = MAX_SPEED * Math.min(1, (last.y - (bottom - EDGE)) / EDGE);
      if (speed !== 0) {
        const before = scroller ? scroller.scrollTop : window.scrollY;
        if (scroller) scroller.scrollTop += speed;
        else window.scrollBy(0, speed);
        const after = scroller ? scroller.scrollTop : window.scrollY;
        if (after !== before) on().onMove(last);
      }
      frame = requestAnimationFrame(autoScroll);
    };

    const lift = () => {
      timer = null;
      lifted = true;
      swallowClick = true;
      on().onArm?.(false);
      if (pointerType !== "touch" && pointerId !== null) {
        try {
          el.setPointerCapture(pointerId);
        } catch {
          // The pointer may already be gone; the window listeners still see it.
        }
      }
      scroller = scrollerOf(el);
      document.documentElement.dataset.dragging = "";
      window.getSelection()?.removeAllRanges();
      on().onLift({ x: last.x, y: last.y, originX: start.x, originY: start.y, pointerType, element: el });
      frame = requestAnimationFrame(autoScroll);
    };

    const teardown = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      if (pointerId !== null && el.hasPointerCapture?.(pointerId)) el.releasePointerCapture(pointerId);
      pointerId = null;
      lifted = false;
      delete document.documentElement.dataset.dragging;
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onPointerCancel);
      document.removeEventListener("selectstart", prevent, true);
      document.removeEventListener("contextmenu", prevent, true);
    };

    const prevent = (e: Event) => e.preventDefault();

    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      last = { x: e.clientX, y: e.clientY };
      if (lifted) {
        e.preventDefault();
        on().onMove(last);
        return;
      }
      const moved = Math.hypot(last.x - start.x, last.y - start.y);
      if (pointerType === "touch") {
        // Moving before the hold is up means the finger wants to scroll: let it.
        if (moved > (opts().touchTolerance ?? 8)) {
          on().onArm?.(false);
          teardown();
        }
        return;
      }
      if (moved >= (opts().distance ?? 4)) lift();
    };

    const onPointerUp = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      const was = lifted;
      if (!was) on().onArm?.(false);
      teardown();
      if (was) on().onDrop({ x: e.clientX, y: e.clientY });
    };

    const onPointerCancel = () => {
      const was = lifted;
      if (!was) on().onArm?.(false);
      teardown();
      if (was) on().onCancel();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !lifted) return;
      e.preventDefault();
      e.stopPropagation();
      teardown();
      on().onCancel();
    };

    const onPointerDown = (e: PointerEvent) => {
      if (opts().disabled || pointerId !== null) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      const target = e.target as Element | null;
      if (target?.closest(opts().ignore ?? "button, a, input, textarea, select, [data-no-drag]")) return;
      pointerId = e.pointerId;
      pointerType = e.pointerType || "mouse";
      start = last = { x: e.clientX, y: e.clientY };
      swallowClick = false;
      window.addEventListener("pointermove", onPointerMove, { passive: false });
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerCancel);
      window.addEventListener("keydown", onKeyDown, true);
      window.addEventListener("blur", onPointerCancel);
      document.addEventListener("selectstart", prevent, true);
      document.addEventListener("contextmenu", prevent, true);
      if (pointerType === "touch") {
        on().onArm?.(true);
        timer = setTimeout(lift, opts().touchDelay ?? 220);
      }
    };

    // Registered before any touch starts and never passive: the only way iOS lets a drag stop the page panning.
    const onTouchMove = (e: TouchEvent) => {
      if (lifted && e.cancelable) e.preventDefault();
    };
    const onClickCapture = (e: MouseEvent) => {
      if (!swallowClick) return;
      swallowClick = false;
      e.preventDefault();
      e.stopPropagation();
    };
    const onNativeDrag = (e: DragEvent) => e.preventDefault();

    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("click", onClickCapture, true);
    el.addEventListener("dragstart", onNativeDrag);
    return () => {
      teardown();
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("click", onClickCapture, true);
      el.removeEventListener("dragstart", onNativeDrag);
    };
  }, [el]);

  return ref;
}

/** The drop zone under a point: the closest ancestor carrying `attr`, read off the element there. */
export function zoneAt(point: DragPoint, attr: string, skip?: Element | null): string | null {
  const stack = document.elementsFromPoint(point.x, point.y);
  for (const node of stack) {
    if (skip && skip.contains(node)) continue;
    const zone = (node as HTMLElement).closest?.(`[${attr}]`);
    if (zone) return zone.getAttribute(attr);
  }
  return null;
}
