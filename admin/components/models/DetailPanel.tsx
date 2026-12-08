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
import {
  DetailInfoCell,
  DetailSectionCard,
  DetailSectionTitle,
} from "@/components/models/DetailSection";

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

  // Header identity, shared by the band's media tile: people
  // records show the round avatar (photo or initials); everything
  // else shows the record's image as a small rounded thumb, or an
  // initial tile when the record has no image at all.
  const headerInitial = (
    selectedItem.avatarName || selectedItem.title || "N"
  )
    .trim()
    .charAt(0)
    .toUpperCase();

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
        {/* ── Identity header band (the User Details language) ── */}
        <div className="shrink-0 border-b border-[var(--border)] bg-[var(--background)] px-5 py-4">
          <div className="flex items-start gap-3.5">
            {isAvatar ? (
              showAvatarImage ? (
                <AvatarViewerTrigger
                  src={currentImage as string}
                  alt={selectedItem.title}
                  sizeClass="w-12 h-12"
                  roundedClass="rounded-full"
                  className="shrink-0 border border-[var(--border)]"
                  onError={() => setFailedAvatarUrl(currentImage ?? null)}
                />
              ) : (
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--primary-soft)] text-sm font-bold text-[var(--primary-dark)]">
                  {selectedItem.avatarName
                    ? personInitials(selectedItem.avatarName)
                    : headerInitial}
                </span>
              )
            ) : selectedItem.image ? (
              <img
                src={currentImage}
                alt=""
                loading="lazy"
                decoding="async"
                className="h-12 w-12 shrink-0 rounded-xl border border-[var(--border)] object-cover"
              />
            ) : (
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[var(--primary-soft)] text-sm font-bold text-[var(--primary-dark)]">
                {headerInitial}
              </span>
            )}

            <div className="min-w-0 flex-1">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                {t(panelTitle)}
              </span>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3
                  className="truncate text-base font-bold text-[var(--text)]"
                  title={selectedItem.title}
                >
                  {selectedItem.title}
                </h3>
                {selectedItem.status && (
                  <StatusPill status={selectedItem.status} />
                )}
              </div>
              {selectedItem.shortDescription && (
                <p
                  className="mt-0.5 truncate text-xs text-[var(--text-muted)]"
                  title={selectedItem.shortDescription}
                >
                  {selectedItem.shortDescription}
                </p>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center rounded-full border border-[var(--border)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-muted)]">
                  {t("ID: #{id}").replace(
                    "{id}",
                    String(
                      selectedItem.publicId ||
                        selectedItem.code ||
                        selectedItem.id,
                    ),
                  )}
                </span>
                {selectedItem.sku && (
                  <span className="inline-flex items-center rounded-full bg-[var(--primary-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--primary-dark)]">
                    {t("SKU: {sku}").replace("{sku}", selectedItem.sku)}
                  </span>
                )}
              </div>

              {/* Pricing & Rating */}
              {(selectedItem.salePrice !== undefined ||
                selectedItem.price !== undefined ||
                selectedItem.rating !== undefined) && (
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  {selectedItem.salePrice !== undefined && (
                    <span className="text-lg font-extrabold leading-none text-[var(--primary)]">
                      {formatMoney(selectedItem.salePrice, 2)}
                    </span>
                  )}
                  {selectedItem.price !== undefined &&
                    selectedItem.price > 0 && (
                      <span className="text-[11px] text-[var(--text-muted)] line-through">
                        {formatMoney(selectedItem.price, 2)}
                      </span>
                    )}
                  {selectedItem.discount ? (
                    <span className="rounded border border-red-500/20 bg-red-500/10 px-1.5 py-0.5 text-[9px] font-bold text-red-500">
                      -{selectedItem.discount}%
                    </span>
                  ) : null}
                  {selectedItem.rating !== undefined && (
                    <span className="ml-auto flex items-center gap-1 text-xs font-semibold text-[var(--text)]">
                      <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                      {selectedItem.rating} ({selectedItem.reviewsCount || 0})
                    </span>
                  )}
                </div>
              )}
            </div>

            {onClose && (
              <button
                onClick={onClose}
                aria-label={t("Close")}
                className="close-x shrink-0 cursor-pointer rounded-lg p-1 text-[var(--text-muted)]"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* ── Scrollable body ─────────────────────────────────── */}
        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-4 [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--primary)] [&::-webkit-scrollbar-track]:bg-[var(--surface)]">
          {/* Gallery — the record's image, large, with its
              thumbnail strip (banner records only; people records
              carry their photo in the header band instead). */}
          {!isAvatar &&
            (currentImage ||
              (selectedItem.gallery && selectedItem.gallery.length > 0)) && (
              <section>
                <DetailSectionTitle>{t("Gallery")}</DetailSectionTitle>
                <DetailSectionCard className="p-3">
                  {currentImage && (
                    <div className="flex h-56 items-center justify-center overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)]">
                      <img
                        src={currentImage}
                        alt={selectedItem.title}
                        loading="lazy"
                        decoding="async"
                        className="max-h-full max-w-full object-contain"
                      />
                    </div>
                  )}
                  {selectedItem.gallery &&
                    selectedItem.gallery.length > 0 && (
                      <div className="mt-2.5 flex items-center gap-2 overflow-x-auto pb-1 [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-[var(--primary)] [&::-webkit-scrollbar-track]:bg-transparent">
                        {selectedItem.gallery.map((img, idx) => (
                          <img
                            key={idx}
                            src={img}
                            loading="lazy"
                            decoding="async"
                            onClick={() => setActiveImage(img)}
                            className={`h-11 w-11 shrink-0 cursor-pointer rounded-lg border object-cover transition-all ${
                              currentImage === img
                                ? "border-[var(--primary)] ring-2 ring-[var(--primary-light)]"
                                : "border-[var(--border)] hover:border-[var(--text-muted)]"
                            }`}
                            alt=""
                          />
                        ))}
                      </div>
                    )}
                </DetailSectionCard>
              </section>
            )}

          {/* Summary — the record's one-line summary, in full. */}
          {selectedItem.shortDescription && (
            <section>
              <DetailSectionTitle>{t("Summary")}</DetailSectionTitle>
              <DetailSectionCard className="p-4">
                <p className="text-xs leading-relaxed text-[var(--text)]">
                  {selectedItem.shortDescription}
                </p>
              </DetailSectionCard>
            </section>
          )}

          {/* Basic Info — label-over-value cells with hairlines. */}
          {selectedItem.attributes &&
            Object.keys(selectedItem.attributes).length > 0 && (
              <section>
                <DetailSectionTitle>{t("Basic Info")}</DetailSectionTitle>
                <div className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
                  {Object.entries(selectedItem.attributes).map(
                    ([attrKey, attrVal]) => {
                      const text =
                        typeof attrVal === "boolean"
                          ? attrVal
                            ? t("Yes")
                            : t("No")
                          : displayAttributeValue(attrKey, attrVal);
                      const copyText =
                        selectedItem.copyableAttributes?.[attrKey];
                      return (
                        <DetailInfoCell
                          key={attrKey}
                          label={t(attrKey.replace(/([A-Z])/g, " $1"))}
                          span={text.length > 40}
                        >
                          {copyText ? (
                            <span className="mt-0.5 flex min-w-0 items-center gap-1">
                              <span
                                className="truncate text-[13px] font-semibold text-[var(--text)]"
                                title={text}
                              >
                                {text}
                              </span>
                              <CopyValueButton
                                text={copyText}
                                label={attrKey}
                              />
                            </span>
                          ) : (
                            <span
                              className="mt-0.5 block truncate text-[13px] font-semibold text-[var(--text)]"
                              title={text}
                            >
                              {text}
                            </span>
                          )}
                        </DetailInfoCell>
                      );
                    },
                  )}
                </div>
              </section>
            )}

          {/* Tags */}
          {selectedItem.tags && selectedItem.tags.length > 0 && (
            <section>
              <DetailSectionTitle>{t("Tags")}</DetailSectionTitle>
              <div className="flex flex-wrap gap-1.5">
                {selectedItem.tags.map((tag) => (
                  <span
                    key={tag}
                    title={tag}
                    className="inline-flex items-center rounded-full bg-[var(--primary-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--primary-dark)]"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            </section>
          )}

          {/* Specifications — the same label-over-value grid. */}
          {selectedItem.specifications &&
            selectedItem.specifications.length > 0 && (
              <section>
                <DetailSectionTitle>
                  {t("Specifications")}
                </DetailSectionTitle>
                <div className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
                  {selectedItem.specifications.map((spec, idx) => (
                    <DetailInfoCell
                      key={idx}
                      label={spec.key}
                      value={spec.value}
                      span={spec.value.length > 40}
                    />
                  ))}
                </div>
              </section>
            )}

          {/* Description — in full; the body scrolls. */}
          {selectedItem.description && (
            <section>
              <DetailSectionTitle>{t("Description")}</DetailSectionTitle>
              <DetailSectionCard className="p-4">
                <p className="whitespace-pre-wrap text-xs leading-relaxed text-[var(--text)]">
                  {selectedItem.description}
                </p>
              </DetailSectionCard>
            </section>
          )}

          {/* Caller-supplied extra sections (e.g. customer profile) */}
          {extraSections}
        </div>

        {/* ── Footer actions ──────────────────────────────────── */}
        <div className="flex shrink-0 flex-col items-center gap-3 border-t border-[var(--border)] bg-[var(--surface)] px-5 py-3.5 sm:flex-row">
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
