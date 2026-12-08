"use client";

import React, { useEffect, useState } from "react";
import { Lock, RotateCcw } from "lucide-react";
import Button from "@/components/ui/Button";
import { apiClient } from "@/services/api";
import { toast } from "@/components/ui/Toast";
import { confirmDialog } from "@/components/ui/ConfirmDialog";
import { formatMoney, useStoreCurrency } from "@/services/currency";
import { useLanguage } from "@/services/i18n";
import {
  DetailSectionCard,
  DetailSectionTitle,
} from "@/components/models/DetailSection";
import type { Order } from "@/config/orderConfig";

/**
 * The order detail's Stripe refund section (Phase 6).
 *
 * Show-don't-remove, like the neighbouring order sections: the
 * section always renders. When the order cannot be refunded
 * through Stripe, the action is shown LOCKED with the reason
 * (not a Stripe payment / not paid / already refunded / refund
 * already in flight). When it can, "Refund via Stripe" opens the
 * house ConfirmDialog with the full refundable amount; the dialog's
 * onConfirm runs the API call, so a Stripe refusal surfaces inside
 * the dialog and the order stays exactly as it was.
 *
 * Truth rule (mirrors the backend): the section only ever claims
 * "Refunded" when the stored refund record says Stripe settled it;
 * a pending refund reads as pending.
 */
export const OrderRefundSection: React.FC<{
  order: Order;
  canEdit: boolean;
  onOrderUpdated: (order: Order) => void;
}> = ({ order, canEdit, onOrderUpdated }) => {
  const { t } = useLanguage();
  useStoreCurrency();
  const [current, setCurrent] = useState<Order>(order);

  useEffect(() => {
    setCurrent(order);
  }, [order]);

  const isStripe = String(current.paymentMethod || "").trim().toLowerCase() === "stripe";
  const isPaypal = String(current.paymentMethod || "").trim().toLowerCase() === "paypal";
  const gateway = isPaypal ? "paypal" : "stripe";
  const gatewayLabel = isPaypal ? "PayPal" : "Stripe";
  const hasPaymentRef = Boolean(String(current.paymentId || "").trim());
  const refundStatus = String(current.refundStatus || "");
  const refunded = refundStatus === "succeeded";
  const pending = refundStatus === "pending";
  const paidOrLegacyRefunded =
    current.paymentStatus === "paid" || current.paymentStatus === "refunded";
  // A legacy order marked refunded by hand (paymentStatus refunded,
  // no Stripe refund record) is still refundable for real.
  const legacyInternalRefund =
    current.paymentStatus === "refunded" && !current.refundId;

  const lockedReason = !canEdit
    ? t("You don't have permission to refund orders.")
    : refunded
      ? t("This order was already refunded through the payment gateway.")
      : pending
        ? t("A gateway refund is already in progress for this order.")
        : (!isStripe && !isPaypal) || !hasPaymentRef
          ? t("This order was not paid through Stripe or PayPal.")
          : !paidOrLegacyRefunded
            ? t("This order has not been paid, so there is nothing to refund.")
            : "";

  const refundable = canEdit && !lockedReason;
  const amountLabel = formatMoney(Number(current.total || 0), 2);

  const handleRefund = async () => {
    const orderId = String(current._id || "");
    if (!orderId) return;
    await confirmDialog({
      title: t("Refund via gateway?"),
      message: t(
        "The payment gateway will refund {amount} to the customer's original payment method. This cannot be undone.",
      ).replace("{amount}", amountLabel),
      confirmLabel: t("Refund via gateway"),
      variant: "danger",
      onConfirm: async () => {
        const { data } = await apiClient.post(`/orders/${orderId}/${gateway}-refund`);
        const updated = data as Order;
        setCurrent(updated);
        onOrderUpdated(updated);
        if (updated.refundStatus === "succeeded") {
          toast.success(t("Refund completed through Stripe."));
        } else if (updated.refundStatus === "pending") {
          toast.success(t("Refund submitted — Stripe is processing it."));
        } else {
          toast.error(t("The refund did not complete."));
        }
      },
    });
  };

  return (
    <section>
      <DetailSectionTitle>{t("Stripe Refund")}</DetailSectionTitle>

      {current.refundId && (
        <DetailSectionCard className="mb-2 space-y-0.5 p-3.5 text-xs text-[var(--text-soft)]">
          <div>
            {t("Refund")}: {current.refundId}
          </div>
          <div>
            {t("Amount")}: {formatMoney(Number(current.refundAmount || 0), 2)}
          </div>
          <div>
            {t("Status")}:{" "}
            {refunded
              ? t("Refunded")
              : pending
                ? t("Refund pending at Stripe")
                : t("Refund failed at Stripe")}
          </div>
        </DetailSectionCard>
      )}
      {legacyInternalRefund && (
        <p className="mb-2 text-xs text-[var(--text-soft)]">
          {t("This order was marked refunded internally, but no money was returned through Stripe yet.")}
        </p>
      )}

      {refundable ? (
        <Button variant="secondary" size="sm" icon={RotateCcw} fullWidth onClick={() => void handleRefund()}>
          {t("Refund via gateway")}
        </Button>
      ) : (
        <div className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--text-muted)]">
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span>{lockedReason}</span>
        </div>
      )}
      {refundable && (
        <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
          {t("Full refund of {amount} through Stripe.").replace("{amount}", amountLabel)}
        </p>
      )}
    </section>
  );
};

export default OrderRefundSection;
