// components/models/MediaOptimizationSection.tsx
//
// The Media detail popup's Image Optimization section: the record's
// PERSISTED optimizer state in plain words, and — for an image the
// optimizer has never run on — the Optimize button itself, right
// where the user is looking at the image. The run goes through the
// shared pipeline (services/imageOptimizer): a smaller result is
// swapped in behind the same record, a not-smaller result marks the
// record already-optimal, and a failure says so plainly and changes
// nothing.
import React, { useState } from "react";
import { AlertCircle, Check, CheckCircle2, Loader2, Zap } from "lucide-react";
import Button from "@/components/ui/Button";
import {
  DetailSectionCard,
  DetailSectionTitle,
} from "@/components/models/DetailSection";
import { optimizeExistingMedia } from "@/services/imageOptimizer";
import { useLanguage } from "@/services/i18n";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MediaRecord = Record<string, any>;

const formatSize = (bytes?: number): string => {
  if (!bytes && bytes !== 0) return "—";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
};

const OPTIMIZABLE_MIMES = ["image/jpeg", "image/png", "image/webp"];

const SpinLoader = () => <Loader2 className="h-4 w-4 shrink-0 animate-spin" />;

export default function MediaOptimizationSection({
  record,
  canEdit,
  onChanged,
}: {
  record: MediaRecord;
  canEdit: boolean;
  /** The record as stored after a successful run — the parent
   *  re-points the popup at it and refreshes the list. */
  onChanged: (updated: MediaRecord) => void;
}) {
  const { t } = useLanguage();
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState(false);

  const opt = record.optimization as
    | { status?: string; originalSize?: number; savedPercent?: number; at?: string }
    | undefined;
  const optimizable = OPTIMIZABLE_MIMES.includes(record.mimeType || "");
  const when = opt?.at ? new Date(opt.at).toLocaleDateString() : "";

  const runOptimize = async () => {
    if (running) return;
    setRunning(true);
    setFailed(false);
    const result = await optimizeExistingMedia(record);
    setRunning(false);
    if (result.outcome === "optimized" || result.outcome === "optimal") {
      if (result.record) onChanged(result.record as MediaRecord);
    } else {
      // 'failed' (fetch/process/upload went wrong) — and 'skipped'
      // cannot occur here: the button only renders for optimizable
      // images with a URL. Either way: plain failure, nothing changed.
      setFailed(true);
    }
  };

  return (
    <section>
      <DetailSectionTitle>{t("Image Optimization")}</DetailSectionTitle>
      <DetailSectionCard className="p-4">
        {opt?.status === "optimized" ? (
          <div className="flex items-start gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600">
              <CheckCircle2 size={17} />
            </span>
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-[var(--text)]">
                {t("Optimized — saved {pct}%")
                  .replace("{pct}", String(opt.savedPercent ?? 0))}
              </p>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                {t("Original size {size}").replace(
                  "{size}",
                  formatSize(opt.originalSize),
                )}
                {when ? ` · ${when}` : ""}
              </p>
            </div>
          </div>
        ) : opt?.status === "optimal" ? (
          <div className="flex items-start gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--surface)] text-[var(--text-soft)]">
              <Check size={17} />
            </span>
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-[var(--text)]">
                {t("Already optimal")}
              </p>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                {t("The optimizer checked this image and kept the original.")}
                {when ? ` · ${when}` : ""}
              </p>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold text-[var(--text)]">
                {t("Not optimized")}
              </p>
              <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                {optimizable
                  ? t("Make this image smaller without losing quality.")
                  : t("Optimization does not apply to this file type.")}
              </p>
              {failed && (
                <p className="mt-1.5 flex items-center gap-1 text-xs font-medium text-red-500">
                  <AlertCircle size={13} />
                  {t("Optimization failed — nothing was changed.")}
                </p>
              )}
            </div>
            {optimizable && canEdit && (
              <Button
                variant="primary"
                size="md"
                icon={running ? SpinLoader : Zap}
                onClick={runOptimize}
                disabled={running}
              >
                {running ? t("Optimizing…") : t("Optimize this image")}
              </Button>
            )}
          </div>
        )}
      </DetailSectionCard>
    </section>
  );
}
