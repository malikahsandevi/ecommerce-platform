"use client";

// System Errors now lives as its own tab inside Settings; this
// route keeps working and renders the same panel.

import SystemErrorsPanel from "@/components/layout/SystemErrorsPanel";

export default function SystemErrorsPage() {
  return (
    <div className="flex-1 min-w-0 p-3 bg-[var(--background)] text-[var(--text)] flex flex-col gap-3">
      <SystemErrorsPanel />
    </div>
  );
}
