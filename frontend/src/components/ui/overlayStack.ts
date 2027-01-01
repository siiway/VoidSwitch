import { useEffect, useSyncExternalStore, type RefObject } from "react";

// Open right-hand drawers/overlays that sit above one another. A drawer that is
// buried under a newer one steps inward (its right edge moves left) so the top
// drawer stands out and the stack is readable.

type Entry = { ref: RefObject<HTMLElement | null> };

const stack: Entry[] = [];
const listeners = new Set<() => void>();
let version = 0;

function emit() {
  version++;
  for (const l of listeners) l();
}

function apply() {
  stack.forEach((entry, index) => {
    const el = entry.ref.current;
    if (!el) return;
    const depthFromTop = stack.length - 1 - index;
    el.style.right = depthFromTop > 0 ? `${Math.min(depthFromTop, 3) * 16}px` : "";
    el.style.transitionProperty = "right";
    el.style.transitionDuration = "150ms";
    el.style.transitionTimingFunction = "ease-out";
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Register an element that is an open right-hand drawer while `open` is true. */
export function useRightOverlayStack(
  open: boolean,
  ref: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    if (!open) return;
    const entry: Entry = { ref };
    stack.push(entry);
    apply();
    emit();
    return () => {
      const i = stack.indexOf(entry);
      if (i >= 0) stack.splice(i, 1);
      const el = ref.current;
      if (el && !stack.some((e) => e.ref === ref)) el.style.right = "";
      apply();
      emit();
    };
  }, [open, ref]);
  useSyncExternalStore(subscribe, () => version, () => version);
}
