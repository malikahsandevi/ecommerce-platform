"use client";

// components/ui/RowCheckbox.tsx
//
// The house square checkbox for list selection (select feature,
// 2026-11-30). The form system's checkbox renders as a switch pill —
// right for settings forms, wrong for data tables — so tables get
// this dedicated box in the same visual language: border in the
// theme border colour, primary fill + check when on, a dash for the
// header's indeterminate (some rows on this page) state. Never a
// native input checkbox.
import React from "react";
import { Check, Lock, Minus } from "lucide-react";

interface RowCheckboxProps {
  checked?: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  /** Disabled because of a permission — shows the lock instead of an
   *  empty box (show-don't-remove). */
  locked?: boolean;
  onChange?: () => void;
  ariaLabel?: string;
  title?: string;
}

export const RowCheckbox: React.FC<RowCheckboxProps> = ({
  checked = false,
  indeterminate = false,
  disabled = false,
  locked = false,
  onChange,
  ariaLabel,
  title,
}) => {
  const isDisabled = disabled || locked;
  const on = checked || indeterminate;
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? "mixed" : checked}
      aria-label={ariaLabel || "Select row"}
      title={title}
      disabled={isDisabled}
      data-row-checkbox="true"
      onClick={(event) => {
        event.stopPropagation();
        if (!isDisabled) onChange?.();
      }}
      className={`inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[5px] border transition-colors ${
        on
          ? "border-transparent bg-[var(--primary)] text-white"
          : "border-[var(--border)] bg-[var(--background)] text-transparent hover:border-[var(--primary)]"
      } ${isDisabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
    >
      {locked ? (
        <Lock className="h-3 w-3 text-[var(--text-muted)]" />
      ) : indeterminate ? (
        <Minus className="h-3 w-3" strokeWidth={3.5} />
      ) : (
        <Check className="h-3 w-3" strokeWidth={3.5} />
      )}
    </button>
  );
};

export default RowCheckbox;
