"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Drag on Pointer Events, written for Safari as much as for Chrome.
 *
 * - A mouse or pen lifts after a short pull, so a click stays a click.
 * - A finger lifts after a short press, so a swipe still scrolls the page. Once lifted, the
 *   element's own non-passive `touchmove` listener stops the page from panning.
 * - Pointer move callbacks are RAF-coalesced so `elementsFromPoint` never runs more than once
 *   per frame, and auto-scroll only schedules RAF when the pointer enters the top/bottom edge.
 */

export interface DragPoint {
  x: number;
  y: number;
}

export interface DragLift extends DragPoint {
  originX: number;
  originY: number;
  pointerType: string;
  element: HTMLElement;
}

export interface DragHandlers {
  onLift: (lift: DragLift) => void;
  onMove: (point: DragPoint) => void;
  onDrop: (point: DragPoint) => void;
  onCancel: () => void;
  onArm?: (armed: boolean) => void;
}

export interface DragOptions {
  disabled?: boolean;
  distance?: number;
  touchDelay?: number;
  touchTolerance?: number;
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
    let scrollFrame = 0;
    let moveFrame = 0;
    let scroller: HTMLElement | null = null;
    let scrollerTop = 0;
    let scrollerBottom = 0;
    let swallowClick = false;

    const opts = () => latest.current.options;
    const on = () => latest.current.handlers;

    const computeEdgeSpeed = () => {
      if (last.y < scrollerTop + EDGE) return -MAX_SPEED * Math.min(1, (scrollerTop + EDGE - last.y) / EDGE);
      if (last.y > scrollerBottom - EDGE) return MAX_SPEED * Math.min(1, (last.y - (scrollerBottom - EDGE)) / EDGE);
      return 0;
    };

    const autoScroll = () => {
      scrollFrame = 0;
      if (!lifted) return;
      const speed = computeEdgeSpeed();
      if (speed === 0) return;
      const before = scroller ? scroller.scrollTop : window.scrollY;
      if (scroller) scroller.scrollTop += speed;
      else window.scrollBy(0, speed);
      const after = scroller ? scroller.scrollTop : window.scrollY;
      if (after !== before) on().onMove(last);
      scrollFrame = requestAnimationFrame(autoScroll);
    };

    const ensureAutoScroll = () => {
      if (!scrollFrame && computeEdgeSpeed() !== 0) {
        scrollFrame = requestAnimationFrame(autoScroll);
      }
    };

    const scheduleMove = () => {
      if (moveFrame) return;
      moveFrame = requestAnimationFrame(() => {
        moveFrame = 0;
        if (!lifted) return;
        on().onMove(last);
        ensureAutoScroll();
      });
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
      if (scroller) {
        const rect = scroller.getBoundingClientRect();
        scrollerTop = Math.max(0, rect.top);
        scrollerBottom = Math.min(window.innerHeight, rect.bottom);
      } else {
        scrollerTop = 0;
        scrollerBottom = window.innerHeight;
      }
      document.documentElement.dataset.dragging = "";
      window.getSelection()?.removeAllRanges();
      on().onLift({ x: last.x, y: last.y, originX: start.x, originY: start.y, pointerType, element: el });
      ensureAutoScroll();
    };

    const teardown = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (scrollFrame) cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
      if (moveFrame) cancelAnimationFrame(moveFrame);
      moveFrame = 0;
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
        scheduleMove();
        return;
      }
      const moved = Math.hypot(last.x - start.x, last.y - start.y);
      if (pointerType === "touch") {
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

export function zoneAt(point: DragPoint, attr: string, skip?: Element | null): string | null {
  const stack = document.elementsFromPoint(point.x, point.y);
  for (const node of stack) {
    if (skip && skip.contains(node)) continue;
    const zone = (node as HTMLElement).closest?.(`[${attr}]`);
    if (zone) return zone.getAttribute(attr);
  }
  return null;
}
