"use client";

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Printer } from "lucide-react";
import Button from "@/components/ui/Button";
import { formatMoney, useStoreCurrency } from "@/services/currency";
import { useLanguage } from "@/services/i18n";
import { getStoreTimeZone, useStoreTimeZone } from "@/services/storeTime";
import {
  storeAddressLines,
  storeDisplayName,
  useStoreInfo,
  type StoreInfo,
} from "@/services/storeInfo";
import type { Order, OrderAddress } from "@/config/orderConfig";

export type PrintKind = "invoice" | "packing";

/** House date format (the SettingsPanels/BackupPanel shape: 30 Nov
 *  2026) resolved in the STORE timezone. */
function formatOrderDate(value?: string): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const tz = getStoreTimeZone();
  try {
    return new Intl.DateTimeFormat("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
      ...(tz ? { timeZone: tz } : {}),
    }).format(date);
  } catch {
    return date.toLocaleDateString("en-GB");
  }
}

const customerName = (order: Order): string => {
  if (!order.user || typeof order.user === "string") return "—";
  const name = [order.user.firstName, order.user.lastName].filter(Boolean).join(" ");
  return name || order.user.email || "—";
};

const addressLines = (address?: OrderAddress): string[] => {
  if (!address) return [];
  const locality = [address.city, address.state, address.zipCode]
    .filter(Boolean)
    .join(", ");
  return [address.street, locality, address.country].filter(
    (line): line is string => Boolean(line && line.trim()),
  );
};

/** Payment method / status codes read as their house labels, the same
 *  mapping the DetailPanel applies (DetailPanel.displayAttributeValue). */
function humanizeCode(
  value: string | undefined,
  t: (key: string) => string,
): string {
  if (!value) return "—";
  const codeMap: Record<string, string> = {
    COD: "Cash on Delivery",
    CARD: "Card",
    BANK_TRANSFER: "Bank Transfer",
  };
  const label =
    codeMap[value.toUpperCase()] ??
    value
      .replace(/_/g, " ")
      .toLowerCase()
      .replace(/\b\w/g, (c) => c.toUpperCase());
  const known = new Set([
    "Pending", "Paid", "Unpaid", "Failed", "Refunded", "Partially Paid",
    "Processing", "Shipped", "Delivered", "Cancelled",
    "Cash on Delivery", "Card", "Bank Transfer",
  ]);
  return known.has(label) ? t(label) : value;
}

const couponCode = (order: Order): string =>
  order.coupon && typeof order.coupon === "object" ? order.coupon.code || "" : "";

const lineMeta = (item: NonNullable<Order["items"]>[number]): string =>
  [item.sku ? `SKU: ${item.sku}` : "", item.variant || ""].filter(Boolean).join(" · ");

/**
 * The printable document itself — a DOCUMENT, not app UI: black on
 * white, A4-friendly, styled entirely by the @media print block in
 * globals.css (the #order-print-root rules), so the admin theme and
 * palette can never leak into the printout. Every figure comes from
 * the order's own recorded snapshot (line names/SKUs/prices, stored
 * totals) — never a live product lookup — so an old order prints
 * exactly as it was placed.
 */
export const OrderPrintDocument: React.FC<{
  order: Order;
  kind: PrintKind;
  store: StoreInfo;
}> = ({ order, kind, store }) => {
  const { t } = useLanguage();
  useStoreCurrency();
  useStoreTimeZone();

  const isInvoice = kind === "invoice";
  const storeName = storeDisplayName(store);
  const storeContact = [store.email, store.phone].filter(Boolean).join(" · ");
  const storeLines = storeAddressLines(store);
  const shipLines = addressLines(order.shippingAddress);
  const billLines = addressLines(order.billingAddress || order.shippingAddress);
  const user = order.user && typeof order.user !== "string" ? order.user : null;
  const items = order.items || [];
  const courier = order.shipment?.courierName || order.shippingCarrier || "";
  const tracking = order.shipment?.trackingNumber || order.trackingNumber || "";
  const discount = Number(order.discount ?? 0);
  const tax = Number(order.tax ?? 0);
  const code = couponCode(order);

  return (
    <div className="opd">
      <header className="opd-head">
        <div>
          <div className="opd-store">{storeName}</div>
          {store.tagline ? <div className="opd-sub">{store.tagline}</div> : null}
          {storeLines.map((line) => (
            <div key={line} className="opd-sub">{line}</div>
          ))}
          {storeContact ? <div className="opd-sub">{storeContact}</div> : null}
          {store.website ? <div className="opd-sub">{store.website}</div> : null}
        </div>
        <div className="opd-title-block">
          <div className="opd-title">{t(isInvoice ? "Invoice" : "Packing Slip")}</div>
          <div className="opd-sub">
            {t("Order Number")}: {order.orderNumber || "—"}
          </div>
          <div className="opd-sub">
            {t("Order Date")}: {formatOrderDate(order.createdAt)}
          </div>
        </div>
      </header>

      <section className="opd-parties">
        {isInvoice && (
          <div className="opd-party">
            <div className="opd-party-title">{t("Bill To")}</div>
            <div className="opd-party-name">{customerName(order)}</div>
            {billLines.map((line) => (
              <div key={line}>{line}</div>
            ))}
            {user?.email ? <div>{user.email}</div> : null}
            {user?.phone ? <div>{user.phone}</div> : null}
          </div>
        )}
        <div className="opd-party">
          <div className="opd-party-title">{t("Ship To")}</div>
          <div className="opd-party-name">{customerName(order)}</div>
          {shipLines.map((line) => (
            <div key={line}>{line}</div>
          ))}
          {!isInvoice && user?.phone ? <div>{user.phone}</div> : null}
        </div>
      </section>

      <table className="opd-table">
        <thead>
          <tr>
            <th className="opd-left">{t("Product")}</th>
            <th className="opd-right">{t("Qty")}</th>
            {isInvoice && <th className="opd-right">{t("Unit Price")}</th>}
            {isInvoice && <th className="opd-right">{t("Amount")}</th>}
          </tr>
        </thead>
        <tbody>
          {items.map((item, idx) => (
            <tr key={idx}>
              <td className="opd-left">
                <div>{item.name || "—"}</div>
                {lineMeta(item) ? <div className="opd-meta">{lineMeta(item)}</div> : null}
              </td>
              <td className="opd-right">{item.quantity ?? 0}</td>
              {isInvoice && (
                <td className="opd-right">{formatMoney(Number(item.price ?? 0), 2)}</td>
              )}
              {isInvoice && (
                <td className="opd-right">
                  {formatMoney(Number(item.price ?? 0) * Number(item.quantity ?? 0), 2)}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>

      {isInvoice ? (
        <>
          <div className="opd-totals">
            <div className="opd-total-row">
              <span>{t("Subtotal")}</span>
              <span>{formatMoney(Number(order.subtotal ?? 0), 2)}</span>
            </div>
            {discount > 0 && (
              <div className="opd-total-row">
                <span>
                  {t("Discount")}
                  {code ? ` (${t("Coupon")}: ${code})` : ""}
                </span>
                <span>-{formatMoney(discount, 2)}</span>
              </div>
            )}
            <div className="opd-total-row">
              <span>{t("Shipping")}</span>
              <span>{formatMoney(Number(order.shippingCost ?? 0), 2)}</span>
            </div>
            {tax > 0 && (
              <div className="opd-total-row">
                <span>{t("Tax")}</span>
                <span>{formatMoney(tax, 2)}</span>
              </div>
            )}
            <div className="opd-total-row opd-grand">
              <span>{t("Grand Total")}</span>
              <span>{formatMoney(Number(order.total ?? 0), 2)}</span>
            </div>
          </div>
          <section className="opd-payment">
            <div>
              {t("Payment Method")}: {humanizeCode(order.paymentMethod, t)}
            </div>
            <div>
              {t("Payment Status")}: {humanizeCode(order.paymentStatus, t)}
            </div>
          </section>
        </>
      ) : (
        <section className="opd-shipment">
          {courier ? (
            <div>
              {t("Courier")}: {courier}
            </div>
          ) : null}
          {tracking ? (
            <div>
              {t("Tracking Number")}: {tracking}
            </div>
          ) : null}
          {order.shippingMethodName ? (
            <div>
              {t("Shipping")}: {order.shippingMethodName}
            </div>
          ) : null}
          {!courier && !tracking && !order.shippingMethodName ? (
            <div>
              {t("Courier")}: ______________________
            </div>
          ) : null}
        </section>
      )}

      {order.customerNote ? (
        <section className="opd-note">
          <span className="opd-party-title">{t("Customer Note")}: </span>
          {order.customerNote}
        </section>
      ) : null}
    </div>
  );
};

/**
 * The order detail's Print section: two actions in the panel's own
 * section style, beside the Shipment section. Printing follows the
 * Orders VIEW permission — the section only exists inside the order
 * detail, which itself renders only for a viewer of the module, so
 * no extra gate (and nothing to lock) applies. Clicking renders the
 * document into the print root (hidden on screen) and calls
 * window.print(); @media print shows only the document.
 */
export const OrderPrintSection: React.FC<{ order: Order }> = ({ order }) => {
  const { t } = useLanguage();
  const store = useStoreInfo();
  const [kind, setKind] = useState<PrintKind | null>(null);

  useEffect(() => {
    if (!kind) return;
    const timer = window.setTimeout(() => window.print(), 400);
    const clear = () => setKind(null);
    window.addEventListener("afterprint", clear);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("afterprint", clear);
    };
  }, [kind]);

  return (
    <div>
      <span className="mb-1 block border-t border-[var(--border)] pt-2 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
        {t("Print")}
      </span>
      <div className="flex gap-2">
        <Button
          variant="secondary"
          size="sm"
          icon={Printer}
          fullWidth
          onClick={() => setKind("invoice")}
        >
          {t("Print Invoice")}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          icon={Printer}
          fullWidth
          onClick={() => setKind("packing")}
        >
          {t("Print Packing Slip")}
        </Button>
      </div>
      {kind &&
        createPortal(
          <div id="order-print-root">
            <OrderPrintDocument order={order} kind={kind} store={store} />
          </div>,
          document.body,
        )}
    </div>
  );
};
