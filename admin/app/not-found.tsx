"use client";

// Unknown admin routes (quick-wins phase): app/[pages]/layout.tsx
// already calls notFound() for any segment that is not a real module,
// but without this file Next.js rendered its bare default 404 — no
// panel styling, no way back. This is the house-style version: the
// admin shell (sidebar + top bar) stays around it, and the card links
// back to the Dashboard. Real routes never reach this file.
import React from "react";
import { useRouter } from "next/navigation";
import { useLanguage } from "@/services/i18n";

export default function NotFound() {
  const { t } = useLanguage();
  const router = useRouter();
  return (
    <div className="flex min-h-[70vh] w-full items-center justify-center p-3">
      <div className="flex w-full max-w-md flex-col items-center justify-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-6 py-16 text-center shadow-sm">
        <p className="text-5xl font-bold text-(--primary)">404</p>
        <h2 className="text-lg font-bold text-[var(--text)]">{t("Page not found")}</h2>
        <p className="max-w-sm text-sm text-[var(--text-muted)]">
          {t("This page does not exist or may have been moved.")}
        </p>
        <button
          type="button"
          onClick={() => router.push("/")}
          className="mt-2 rounded-lg px-4 py-2 text-sm font-semibold shadow-sm transition-opacity hover:opacity-90"
          style={{ background: "var(--primary)", color: "var(--primary-text, #ffffff)" }}
        >
          {t("Back to Dashboard")}
        </button>
      </div>
    </div>
  );
}
