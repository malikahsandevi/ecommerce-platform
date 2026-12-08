// components/ui/DetailPanel.tsx
import React, { useEffect, useRef, useState } from "react";
import {
  X,
  Star,
  Pencil,
  Trash2,
  Copy,
  Check,
  type LucideIcon,
} from "lucide-react";
import Button from "@/components/ui/Button";
import { StatusPill } from "@/components/models/CreateTable";
import { AvatarViewerTrigger } from "@/components/ui/AvatarViewer";
import { formatMoney, useStoreCurrency } from "@/services/currency";
import { useScrollLock } from "@/hooks/useScrollLock";
import { useLanguage } from "@/services/i18n";

export interface DetailSpecification {
  key: string;
  value: string;
}

export interface DetailPanelData {
  id: string | number;
  /** Short public code (6 chars, A–Z0–9) — shown instead of the raw id. */
  code?: string;
  /** Same 6-char public ID under a separate field for resources whose
   *  `code` is taken by the record itself (coupons: the redeem code).
   *  Wins over `code` in the header ID line. */
  publicId?: string;
  title: string;
  sku?: string;
  status?: string;
  image?: string;
  /** "banner" (default) shows the big image block above the title;
   *  "avatar" shows a small round thumbnail beside the title instead
   *  (people records — customers/users). */
  imageVariant?: "banner" | "avatar";
  /** For "avatar" records whose person differs from the title (an
   *  order's buyer, a review's reviewer): the person's name, whose
   *  initials fill the round tile when there is no photo. */
  avatarName?: string;
  gallery?: string[];
  price?: number;
  salePrice?: number;
  discount?: number;
  rating?: number;
  reviewsCount?: number;
  shortDescription?: string;
  description?: string;
  tags?: string[];
  specifications?: DetailSpecification[];
  attributes?: Record<string, string | number | boolean | null | undefined>;
  /** Attribute label → full text for a small copy button rendered after that attribute's (truncated) value. */
  copyableAttributes?: Record<string, string>;
}

/** A person's initials — the same rule the TopBar avatar uses (first
 *  word + last word; a single word gives its first two letters). */
function personInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "N";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Small copy-to-clipboard button shown after a truncated attribute value. */
function CopyValueButton({ text, label }: { text: string; label?: string }) {
  const { t } = useLanguage();

  const [copied, setCopied] = useState(false);

  const handleCopy = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        throw new Error("Clipboard API unavailable");
      }
    } catch {
      // Fallback for contexts where the Clipboard API is missing/blocked.
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand("copy");
      } catch {
        /* best effort */
      }
      document.body.removeChild(textarea);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      title={copied ? t("Copied!") : t("Copy {label}").replace("{label}", label ?? t("value"))}
      aria-label={copied ? t("Copied") : t("Copy {label}").replace("{label}", label ?? t("value"))}
      className="shrink-0 cursor-pointer rounded p-0.5 text-[var(--text-muted)] transition-colors hover:bg-[var(--surface)] hover:text-[var(--primary)]"
    >
      {copied ? (
        <Check className="h-3.5 w-3.5 text-green-500" />
      ) : (
        <Copy className="h-3.5 w-3.5" />
      )}
    </button>
  );
}

export interface DetailPanelProps<T extends DetailPanelData> {
  selectedItem?: T | null;
  onClose?: () => void;
  panelTitle?: string;
  /** Legacy empty-state props from the panel's inline-column days. The
   *  detail view is a popup now (Ahsan's order): with nothing selected
   *  nothing renders — the old slot permanently shows the module's
   *  graphs — so these are accepted for API compatibility only. */
  emptyTitle?: string;
  emptyDescription?: string;
  emptyIcon?: LucideIcon;
  onEdit?: (item: T) => void;
  onDelete?: (id: string | number) => void;
  editLabel?: string;
  deleteLabel?: string;
  renderCustomActions?: (item: T) => React.ReactNode;
  /** Extra sections rendered at the end of the scrollable body, in the
   *  panel's own section style (e.g. the customer shopping profile). */
  extraSections?: React.ReactNode;
}

export function DetailPanel<T extends DetailPanelData>({
  selectedItem,
  onClose,
  panelTitle = "Item Details",
  onEdit,
  onDelete,
  editLabel = "Edit",
  deleteLabel = "Delete",
  renderCustomActions,
  extraSections,
}: DetailPanelProps<T>) {
  // Prices follow the store currency setting.
  useStoreCurrency();
  const { t } = useLanguage();

  const displayAttributeValue = (attrKey: string, attrVal: unknown): string => {
    if (typeof attrVal !== "string") return String(attrVal ?? "-");
    const keyLabel = attrKey.replace(/([A-Z])/g, " $1").trim().toLowerCase();
    // The category parent row's "Main Category" is a UI label the
    // config synthesises for top-level categories, not data — it
    // translates like the other known labels below.
    if (keyLabel === "parent category" && attrVal === "Main Category") {
      return t("Main Category");
    }
    if (
      !["role", "payment status", "payment method", "moderation status", "account status"].includes(keyLabel)
    ) {
      return attrVal;
    }
    const codeMap: Record<string, string> = {
      COD: "Cash on Delivery",
      CARD: "Card",
      BANK_TRANSFER: "Bank Transfer",
    };
    const label =
      codeMap[attrVal.toUpperCase()] ??
      attrVal
        .replace(/_/g, " ")
        .toLowerCase()
        .replace(/\b\w/g, (c) => c.toUpperCase());
    const known = new Set([
      "Super Admin", "Admin", "Manager", "Editor", "Support", "Customer", "Staff",
      "Pending", "Paid", "Unpaid", "Failed", "Refunded", "Partially Paid",
      "Processing", "Shipped", "Delivered", "Cancelled", "Active", "Inactive",
      "Approved", "Rejected", "Spam", "Published", "Draft",
      "Cash on Delivery", "Card", "Bank Transfer",
    ]);
    return known.has(label) ? t(label) : attrVal;
  };
  const [activeImage, setActiveImage] = useState<string | null>(null);

  // Selected item change hone par image reset karein
  const currentImage = activeImage || selectedItem?.image;
  const isAvatar = selectedItem?.imageVariant === "avatar";
  // Avatar <img> failures fall back to the initial tile (keyed by URL,
  // the same pattern the TopBar avatar uses).
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);
  const showAvatarImage = Boolean(
    isAvatar && currentImage && failedAvatarUrl !== currentImage,
  );

  // ── Popup behaviour (house modal rules) ─────────────────────────────
  // Escape closes; a backdrop press closes ONLY when the press both
  // started and ended on the backdrop itself (the ConfirmDialog
  // pattern), and a backdrop close is always a plain close/cancel.
  const panelRef = useRef<HTMLDivElement>(null);
  const backdropPressRef = useRef(false);
  const selectedId = selectedItem?.id ?? null;

  // Scroll lock (shared popup rule): the page behind stays put
  // while the panel is open; only the panel's own body scrolls.
  useScrollLock(selectedId !== null);

  useEffect(() => {
    if (selectedId === null || !onClose) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedId, onClose]);

  // Focus lands on the popup when it opens (and when it re-points at
  // another record), so keyboard users start inside it.
  useEffect(() => {
    if (selectedId !== null) panelRef.current?.focus();
  }, [selectedId]);

  if (!selectedItem) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/50 backdrop-blur-xs animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-label={t(panelTitle)}
      onMouseDown={(event) => {
        backdropPressRef.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        if (backdropPressRef.current && event.target === event.currentTarget) {
          onClose?.();
        }
        backdropPressRef.current = false;
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="bg-[var(--surface)] rounded-2xl shadow-2xl w-full max-w-4xl max-h-[92vh] overflow-hidden flex flex-col border border-[var(--border)] outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border)] shrink-0">
          <h3 className="font-bold text-[var(--text)] text-sm">
            {t(panelTitle)}
          </h3>
          {onClose && (
            <button
              onClick={onClose}
              aria-label={t("Close")}
              className="close-x text-[var(--text-muted)] cursor-pointer p-1 rounded-lg"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Scrollable body */}
        <div className="px-4 py-3 overflow-y-auto flex flex-col space-y-3 flex-1 [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-[var(--surface)] [&::-webkit-scrollbar-thumb]:bg-[var(--primary)] [&::-webkit-scrollbar-thumb]:rounded-full">
          <div className="flex flex-col gap-3 sm:flex-row">
            {/* Media & Key Header Stats */}
            <div className="w-full sm:w-5/12 space-y-2 shrink-0 bg-[var(--background)] rounded-2xl p-2 self-start">
              {selectedItem.image && !isAvatar && (
                <div className="h-44 sm:h-48 flex items-center justify-center overflow-hidden border border-[var(--border)] bg-[var(--surface)] rounded-2xl">
                  <img
                    src={currentImage}
                    alt={selectedItem.title}
                    loading="lazy"
                    decoding="async"
                    className="max-h-full max-w-full object-contain"
                  />
                </div>
              )}

              {selectedItem.gallery && selectedItem.gallery.length > 0 && (
                <div className="flex items-center gap-2 overflow-x-auto px-[3px] pt-[2px] pb-[8px] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar-track]:bg-[var(--surface)] [&::-webkit-scrollbar-thumb]:bg-[var(--primary)] [&::-webkit-scrollbar-thumb]:rounded-full">
                  {selectedItem.gallery.map((img, idx) => (
                    <img
                      key={idx}
                      src={img}
                      loading="lazy"
                      decoding="async"
                      onClick={() => setActiveImage(img)}
                      className={`w-10 h-10 shrink-0 rounded-lg object-cover border cursor-pointer transition-all ${
                        currentImage === img
                          ? "border-[var(--primary)] ring-2 ring-[var(--primary-light)]"
                          : "border-[var(--border)] hover:border-[var(--text-muted)]"
                      }`}
                      alt=""
                    />
                  ))}
                </div>
              )}

              {/* Title, SKU & Status */}
              <div className="flex items-start justify-between gap-2 pt-1">
                <div className="flex items-center gap-2.5 min-w-0">
                  {isAvatar &&
                    (showAvatarImage ? (
                      <AvatarViewerTrigger
                        src={currentImage as string}
                        alt={selectedItem.title}
                        sizeClass="w-10 h-10"
                        roundedClass="rounded-full"
                        className="border border-[var(--border)]"
                        onError={() => setFailedAvatarUrl(currentImage ?? null)}
                      />
                    ) : (
                      <span className="w-10 h-10 shrink-0 rounded-full bg-[var(--primary-soft)] text-[var(--primary)] flex items-center justify-center text-sm font-bold">
                        {selectedItem.avatarName
                          ? personInitials(selectedItem.avatarName)
                          : (selectedItem.title.trim().charAt(0) || "N").toUpperCase()}
                      </span>
                    ))}
                  <div className="min-w-0">
                  <h4
                    className="font-bold text-[var(--text)] text-sm truncate"
                    title={selectedItem.title}
                  >
                    {selectedItem.title}
                  </h4>
                  <div className="text-[10px] text-[var(--text-muted)] flex items-center gap-2">
                    <span>{t("ID: #{id}").replace("{id}", String(selectedItem.publicId || selectedItem.code || selectedItem.id))}</span>
                    {selectedItem.sku && (
                      <>
                        <span>•</span>
                        <span className="truncate" title={selectedItem.sku}>
                          {t("SKU: {sku}").replace("{sku}", selectedItem.sku as string)}
                        </span>
                      </>
                    )}
                  </div>
                  </div>
                </div>

                {selectedItem.status && (
                  <span className="shrink-0">
                    <StatusPill status={selectedItem.status} />
                  </span>
                )}
              </div>

              {/* Pricing & Rating */}
              {(selectedItem.salePrice !== undefined ||
                selectedItem.price !== undefined ||
                selectedItem.rating !== undefined) && (
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-baseline gap-2 flex-wrap">
                    {selectedItem.salePrice !== undefined && (
                      <span className="text-xl font-extrabold text-[var(--primary)]">
                        {formatMoney(selectedItem.salePrice, 2)}
                      </span>
                    )}

                    {selectedItem.price !== undefined &&
                      selectedItem.price > 0 && (
                        <span className="text-[var(--text-muted)] line-through text-[10px]">
                          {formatMoney(selectedItem.price, 2)}
                        </span>
                      )}

                    {selectedItem.discount ? (
                      <span className="bg-red-500/10 text-red-500 border border-red-500/20 text-[9px] font-bold px-1.5 py-0.5 rounded">
                        -{selectedItem.discount}%
                      </span>
                    ) : null}
                  </div>

                  {selectedItem.rating !== undefined && (
                    <span className="flex items-center gap-1 font-semibold text-[var(--text)] text-xs">
                      <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
                      {selectedItem.rating} ({selectedItem.reviewsCount || 0})
                    </span>
                  )}
                </div>
              )}

              {/* Short Description */}
              {selectedItem.shortDescription && (
                <div className="bg-[var(--surface)] p-2 rounded-lg border border-[var(--border)]">
                  <span className="text-[10px] font-bold text-[var(--text-muted)] block mb-0.5 uppercase tracking-wider">
                    {t("Summary")}
                  </span>
                  <p
                    className="text-xs text-[var(--text)] line-clamp-2 cursor-help"
                    title={selectedItem.shortDescription}
                  >
                    {selectedItem.shortDescription}
                  </p>
                </div>
              )}
            </div>

            {/* Attributes & Specifications Section */}
            <div className="w-full sm:w-7/12 space-y-3 min-w-0">
              {selectedItem.attributes &&
                Object.keys(selectedItem.attributes).length > 0 && (
                  <>
                    <span className="text-[10px] font-bold text-[var(--text-muted)] block mb-1 uppercase tracking-wider border-t border-[var(--border)] pt-2 sm:border-transparent sm:pt-0">
                      {t("Basic Info")}
                    </span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-2 text-xs">
                      {Object.entries(selectedItem.attributes).map(
                        ([attrKey, attrVal]) => (
                          <div
                            key={attrKey}
                            className="flex justify-between gap-3 bg-[var(--background)] p-1.5 rounded border border-[var(--border)]"
                          >
                            <span className="text-[var(--text-muted)] capitalize">
                              {t(attrKey.replace(/([A-Z])/g, " $1"))}
                            </span>
                            <span className="flex min-w-0 items-center justify-end gap-1">
                              <span
                                className="font-semibold text-[var(--text)] text-right truncate max-w-[140px]"
                                title={String(attrVal ?? "-")}
                              >
                                {typeof attrVal === "boolean"
                                  ? attrVal
                                    ? t("Yes")
                                    : t("No")
                                  : displayAttributeValue(attrKey, attrVal)}
                              </span>
                              {selectedItem.copyableAttributes?.[attrKey] ? (
                                <CopyValueButton
                                  text={
                                    selectedItem.copyableAttributes[attrKey]
                                  }
                                  label={attrKey}
                                />
                              ) : null}
                            </span>
                          </div>
                        )
                      )}
                    </div>
                  </>
                )}

              {/* Tags */}
              {selectedItem.tags && selectedItem.tags.length > 0 && (
                <div className="flex justify-between items-start gap-2 pt-1">
                  <span className="text-[var(--text-muted)] shrink-0 text-xs">
                    {t("Tags")}
                  </span>
                  <div className="flex flex-wrap gap-1 justify-end max-w-[220px]">
                    {selectedItem.tags.map((tag) => (
                      <span
                        key={tag}
                        title={tag}
                        className="bg-[var(--background)] text-[var(--text)] px-1.5 py-0.5 rounded text-[10px] font-semibold border border-[var(--border)] truncate max-w-[100px]"
                      >
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Specifications */}
              {selectedItem.specifications &&
                selectedItem.specifications.length > 0 && (
                  <div className="pt-2 border-t border-[var(--border)]">
                    <span className="text-[10px] font-bold text-[var(--text-muted)] block mb-1 uppercase tracking-wider">
                      {t("Specifications")}
                    </span>
                    <div className="space-y-1">
                      {selectedItem.specifications.map((spec, idx) => (
                        <div
                          key={idx}
                          className="flex justify-between gap-2 text-[11px] bg-[var(--background)] px-2 py-1 rounded border border-[var(--border)]"
                        >
                          <span
                            className="font-medium text-[var(--text-muted)] truncate max-w-[120px]"
                            title={spec.key}
                          >
                            {spec.key}
                          </span>
                          <span
                            className="font-bold text-[var(--text)] truncate max-w-[140px]"
                            title={spec.value}
                          >
                            {spec.value}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

              {/* Full Description */}
              {selectedItem.description && (
                <div className="pt-2 border-t border-[var(--border)]">
                  <span className="text-[10px] font-bold text-[var(--text-muted)] block mb-0.5 uppercase tracking-wider">
                    {t("Description")}
                  </span>
                  <p
                    className="text-[11px] text-[var(--text)] leading-relaxed line-clamp-3 cursor-help bg-[var(--background)] p-2 rounded border border-[var(--border)]"
                    title={selectedItem.description}
                  >
                    {selectedItem.description}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Caller-supplied extra sections (e.g. customer profile) */}
          {extraSections}
        </div>

        {/* Action Buttons */}
        <div className="px-4 py-3 border-t border-[var(--border)] flex flex-col sm:flex-row items-center gap-3 bg-[var(--surface)] shrink-0">
          {renderCustomActions ? (
            renderCustomActions(selectedItem)
          ) : (
            <>
              {onEdit && (
                <Button
                  variant="secondary"
                  size="md"
                  icon={Pencil}
                  fullWidth
                  onClick={() => onEdit(selectedItem)}
                >
                  {t(editLabel)}
                </Button>
              )}

              {onDelete && (
                <Button
                  variant="danger"
                  size="md"
                  icon={Trash2}
                  fullWidth
                  onClick={() => onDelete(selectedItem.id)}
                >
                  {t(deleteLabel)}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
