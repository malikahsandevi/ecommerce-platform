import { useEffect } from "react";

/**
 * Shared popup scroll lock — Ahsan's rule (2026-12-08): while ANY
 * popup is open, the page behind it must NOT scroll and must not be
 * interacted with; only the popup's own inner content may scroll.
 * Every popup in the panel calls `useScrollLock(isOpen)`:
 *
 *   useScrollLock(isOpen);
 *   if (!isOpen) return null;
 *   return <div className="fixed inset-0 …">…</div>;
 *
 * The lock is reference-counted at module level, so STACKED popups
 * (SecurityCheck over a settings form, the cropper or the media
 * picker over a form modal, a confirm over a detail panel) keep the
 * page locked until the LAST popup closes — closing the top one
 * never unlocks the page out from under the one below.
 *
 * The lock only toggles `overflow` on <html> and <body>; the scroll
 * offset is never touched, so the page's scroll position is exactly
 * where it was when the popup opened. The popups' full-viewport
 * backdrops (the other half of the rule) block every pointer event
 * to the page beneath, and a backdrop press closes the popup — see
 * useBackdropClose and the ConfirmDialog press pattern.
 *
 * Deliberately NOT used by transient dropdowns/menus (Select,
 * DatePicker, DateRangePicker, search results): those close on an
 * outside click but never lock the page.
 */
let lockCount = 0;
let savedBodyOverflow: string | null = null;
let savedRootOverflow: string | null = null;

function acquireScrollLock() {
  if (typeof document === "undefined") return;
  if (lockCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    savedRootOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
  }
  lockCount += 1;
}

function releaseScrollLock() {
  if (typeof document === "undefined") return;
  lockCount = Math.max(0, lockCount - 1);
  if (lockCount === 0) {
    document.body.style.overflow = savedBodyOverflow ?? "";
    document.documentElement.style.overflow = savedRootOverflow ?? "";
    savedBodyOverflow = null;
    savedRootOverflow = null;
  }
}

export function useScrollLock(active = true) {
  useEffect(() => {
    if (!active) return;
    acquireScrollLock();
    return releaseScrollLock;
  }, [active]);
}

export default useScrollLock;
