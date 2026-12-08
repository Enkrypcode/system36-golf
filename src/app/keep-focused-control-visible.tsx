"use client";

import { useEffect } from "react";

const keyboardFields = 'input:not([type="checkbox"], [type="radio"], [type="file"], [type="range"], [type="button"], [readonly]), textarea:not([readonly]), [contenteditable="true"]';

export function KeepFocusedControlVisible() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let frame = 0;

    const reveal = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const field = document.activeElement;
        if (!(field instanceof HTMLElement) || !field.matches(keyboardFields)) return;
        // iOS can shrink only the visual viewport when showing the keyboard.
        const layoutHeight = document.documentElement.clientHeight;
        if (Math.abs(viewport.scale - 1) > 0.01 || layoutHeight - viewport.height < 100) return;
        const bottom = viewport.offsetTop + viewport.height - 14;
        let overflow = field.getBoundingClientRect().bottom - bottom;
        if (overflow <= 0) return;

        for (let parent = field.parentElement; parent && overflow > 0; parent = parent.parentElement) {
          if (parent === document.scrollingElement) break;
          if (!/auto|scroll/.test(getComputedStyle(parent).overflowY)) continue;
          const previous = parent.scrollTop;
          parent.scrollTop += overflow;
          overflow -= parent.scrollTop - previous;
        }
        if (overflow > 0 && !field.closest("dialog[open], [aria-modal='true']")) window.scrollBy(0, overflow);
      });
    };

    viewport.addEventListener("resize", reveal);
    document.addEventListener("focusin", reveal);
    return () => {
      viewport.removeEventListener("resize", reveal);
      document.removeEventListener("focusin", reveal);
      cancelAnimationFrame(frame);
    };
  }, []);

  return null;
}
