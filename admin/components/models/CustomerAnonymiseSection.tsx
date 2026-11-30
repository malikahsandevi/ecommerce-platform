"use client";

import React, { useState } from "react";
import { ShieldAlert, UserX } from "lucide-react";
import Button from "@/components/ui/Button";
import { extractApiError } from "@/services/api";
import { toast } from "@/components/ui/Toast";
import { confirmDialog } from "@/components/ui/ConfirmDialog";
import { securityCheckDialog } from "@/components/ui/SecurityCheckDialog";
import {
  customerAnonymiseService,
  type AnonymisePreview,
} from "@/services/resourceRegistry";
import { useLanguage } from "@/services/i18n";
import type { Customer } from "@/config/customerConfig";

const SectionTitle: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="mb-1 block border-t border-[var(--border)] pt-2 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
    {children}
  </span>
);

/**
 * The customer detail's Anonymise action (Phase 14) — the erasure
 * path for a customer who asks for their personal data to be removed.
 *
 * Show-don't-remove: the section always renders on a customer record.
 * An already-anonymised customer shows the Anonymised state instead
 * of the action (it cannot run twice); without the Customers DELETE
 * permission the button renders disabled with the reason under it —
 * the server enforces the same gate regardless.
 *
 * The flow mirrors the house sensitive-action pattern: the
 * ConfirmDialog first (plainly irreversible copy, plus the open
 * orders/returns counts fetched from the preview endpoint), then the
 * per-action SecurityCheck — the caller's own password rides with the
 * anonymise request and the server verifies it before anything runs.
 * A wrong password changes nothing and the server's message is shown.
 */
export const CustomerAnonymiseSection: React.FC<{
  customer: Customer;
  canDelete: boolean;
  onAnonymised: (updated: Customer) => void;
}> = ({ customer, canDelete, onAnonymised }) => {
  const { t } = useLanguage();
  const [busy, setBusy] = useState(false);

  if (customer.anonymised) {
    return (
      <div className="pt-1">
        <SectionTitle>{t("Privacy")}</SectionTitle>
        <div className="flex items-start gap-2 rounded border border-[var(--border)] bg-[var(--background)] p-2">
          <ShieldAlert size={14} className="mt-0.5 shrink-0 text-[var(--text-muted)]" />
          <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
            {t(
              "This customer was anonymised on {date}. Their personal data has been erased and the account can no longer sign in. Order financial records are retained.",
            ).replace(
              "{date}",
              customer.anonymisedAt
                ? new Date(customer.anonymisedAt).toLocaleDateString()
                : "—",
            )}
          </p>
        </div>
      </div>
    );
  }

  const handleAnonymise = async () => {
    // The counts the confirm warns about — fetched BEFORE the dialog
    // opens (its detailsText form), so a failed preview simply leaves
    // the plain confirm working without the warning lines.
    let preview: AnonymisePreview | null = null;
    try {
      preview = await customerAnonymiseService.preview(customer._id);
    } catch {
      preview = null;
    }
    const detailLines: string[] = [];
    if (preview && preview.openOrders > 0) {
      detailLines.push(
        t("This customer has {count} open orders. Anonymising will not block their fulfilment.").replace(
          "{count}",
          String(preview.openOrders),
        ),
      );
    }
    if (preview && preview.openReturns > 0) {
      detailLines.push(
        t("This customer has {count} open returns. Anonymising will not block their handling.").replace(
          "{count}",
          String(preview.openReturns),
        ),
      );
    }

    const confirmed = await confirmDialog({
      title: t("Anonymise Customer"),
      message: t(
        "This permanently erases this customer's personal data — name, email, phone, addresses, photo, cart and wishlist — and the account will never be able to sign in again. Orders keep their amounts, items and dates for the shop's financial records, with the customer's personal details removed. This cannot be undone.",
      ),
      detailsText: detailLines.length > 0 ? detailLines.join("\n") : undefined,
      confirmLabel: t("Anonymise Customer"),
      variant: "danger",
    });
    if (!confirmed) return;

    const securityPassword = await securityCheckDialog({
      title: t("Security check"),
      message: t("Enter your own account password to anonymise this customer."),
      confirmLabel: t("Verify & Anonymise"),
    });
    if (!securityPassword) return;

    setBusy(true);
    try {
      const result = await customerAnonymiseService.anonymise(
        customer._id,
        securityPassword,
      );
      toast.success(t("Customer anonymised."));
      onAnonymised(result.user as unknown as Customer);
    } catch (error) {
      toast.error(extractApiError(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pt-1">
      <SectionTitle>{t("Privacy")}</SectionTitle>
      <p className="mb-2 text-[11px] leading-relaxed text-[var(--text-muted)]">
        {t(
          "If this customer asks for their data to be erased, anonymising removes their personal data while keeping the shop's financial records.",
        )}
      </p>
      <Button
        variant="danger"
        size="md"
        icon={UserX}
        fullWidth
        disabled={!canDelete || busy}
        onClick={() => void handleAnonymise()}
      >
        {t("Anonymise Customer")}
      </Button>
      {!canDelete && (
        <p className="mt-2 text-[11px] text-[var(--text-muted)]">
          {t("Requires the Customers delete permission.")}
        </p>
      )}
    </div>
  );
};

export default CustomerAnonymiseSection;
