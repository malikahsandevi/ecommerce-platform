"use client";

import React, { useEffect, useState } from "react";
import { Lock, MessageSquareReply, Pencil, Trash2 } from "lucide-react";
import Button from "@/components/ui/Button";
import { apiClient, extractApiError } from "@/services/api";
import { toast } from "@/components/ui/Toast";
import { confirmDialog } from "@/components/ui/ConfirmDialog";
import { useLanguage } from "@/services/i18n";
import type { ProductReview } from "@/config/reviewConfig";

/**
 * The review detail's Store Reply section (Phase 8).
 *
 * One public reply per review, written by staff. Show-don't-remove:
 * the section always renders — without the Reviews EDIT permission
 * it shows the existing reply read-only above a locked notice
 * instead of the form. Saving goes through PUT /reviews/:id/reply
 * (create or replace) and deleting through DELETE on the same path;
 * the server enforces the same permission regardless.
 *
 * Visibility: a reply may be written on a review of ANY moderation
 * status, but the storefront only serves approved reviews — so a
 * reply on a pending/rejected review appears publicly only once the
 * review itself is approved. The note under the form says so.
 */
export const ReviewReplySection: React.FC<{
  review: ProductReview;
  canEdit: boolean;
  onReviewUpdated: (review: ProductReview) => void;
}> = ({ review, canEdit, onReviewUpdated }) => {
  const { t } = useLanguage();
  const [current, setCurrent] = useState<ProductReview>(review);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  // A different review opened → the section follows it.
  useEffect(() => {
    setCurrent(review);
    setEditing(false);
    setDraft(review.reply?.text || review.reply?.content || "");
  }, [review]);

  const replyText = current.reply?.text || current.reply?.content || "";
  const hasReply = Boolean(replyText);
  const authorName =
    current.reply?.repliedByName ||
    (current.reply?.repliedBy && typeof current.reply.repliedBy === "object"
      ? [current.reply.repliedBy.firstName, current.reply.repliedBy.lastName]
          .filter(Boolean)
          .join(" ")
          .trim() || current.reply.repliedBy.username || ""
      : "");
  const formatDate = (value?: string) =>
    value ? new Date(value).toLocaleDateString() : "";
  const repliedLabel = formatDate(current.reply?.repliedAt);
  const editedLabel =
    current.reply?.updatedAt &&
    current.reply?.repliedAt &&
    new Date(current.reply.updatedAt).getTime() > new Date(current.reply.repliedAt).getTime()
      ? formatDate(current.reply.updatedAt)
      : "";
  const reviewId = String(current._id || current.id || "");

  const applyUpdated = (updated: ProductReview) => {
    setCurrent(updated);
    setDraft(updated.reply?.text || "");
    setEditing(false);
    onReviewUpdated(updated);
  };

  const handleSave = async () => {
    if (!reviewId) return;
    setSaving(true);
    try {
      const { data } = await apiClient.put(`/reviews/${reviewId}/reply`, {
        text: draft.trim(),
      });
      applyUpdated(data as ProductReview);
      toast.success(t("Reply saved."));
    } catch (error) {
      toast.error(extractApiError(error));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!reviewId) return;
    await confirmDialog({
      title: t("Delete Reply?"),
      message: t("The store reply will be removed from this review."),
      confirmLabel: t("Delete Reply"),
      variant: "danger",
      onConfirm: async () => {
        const { data } = await apiClient.delete(`/reviews/${reviewId}/reply`);
        applyUpdated(data as ProductReview);
        toast.success(t("Reply deleted."));
      },
    });
  };

  return (
    <div>
      <span className="mb-1 block border-t border-[var(--border)] pt-2 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
        {t("Store Reply")}
      </span>

      {hasReply && !editing && (
        <div className="mb-2 rounded-lg border border-[var(--border)] bg-[var(--background)] p-2">
          <p className="whitespace-pre-wrap text-xs leading-relaxed text-[var(--text)]">
            {replyText}
          </p>
          <p className="mt-1.5 text-[10px] text-[var(--text-muted)]">
            {[authorName, repliedLabel].filter(Boolean).join(" · ")}
            {editedLabel
              ? ` · ${t("Edited")} ${editedLabel}`
              : ""}
          </p>
        </div>
      )}

      {!canEdit ? (
        <div className="flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--text-muted)]">
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span>{t("You don't have permission to reply to reviews.")}</span>
        </div>
      ) : hasReply && !editing ? (
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            icon={Pencil}
            fullWidth
            onClick={() => {
              setDraft(replyText);
              setEditing(true);
            }}
          >
            {t("Edit")}
          </Button>
          <Button
            variant="danger"
            size="sm"
            icon={Trash2}
            fullWidth
            onClick={() => void handleDelete()}
          >
            {t("Delete")}
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          {!hasReply && (
            <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
              {t("No reply yet.")}
            </p>
          )}
          <textarea
            rows={3}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t("Write a reply to this review...")}
            className="w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--text)] outline-none transition-colors focus:border-[var(--primary)]"
          />
          <div className="flex items-center gap-2">
            <Button
              variant="primary"
              size="sm"
              icon={MessageSquareReply}
              fullWidth
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {t("Save Reply")}
            </Button>
            {editing && (
              <Button
                variant="secondary"
                size="sm"
                fullWidth
                disabled={saving}
                onClick={() => {
                  setDraft(replyText);
                  setEditing(false);
                }}
              >
                {t("Cancel")}
              </Button>
            )}
          </div>
        </div>
      )}

      {current.status !== "approved" && (
        <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
          {t("This reply will be visible on the storefront once the review is approved.")}
        </p>
      )}
    </div>
  );
};

export default ReviewReplySection;
