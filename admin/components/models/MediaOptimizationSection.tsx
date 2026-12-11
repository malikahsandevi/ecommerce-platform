// components/models/MediaOptimizationSection.tsx
//
// The Media detail popup's Image Optimization section. It tells the
// WHOLE story in plain words, from the record's persisted facts:
// what the file WAS and what it BECAME ("PNG · 4.2 MB · 4000 × 3000
// → WebP · 380 KB · 2560 × 1920, −91%"), or what was checked and
// kept when it was already optimal, or — for an image the optimizer
// never ran on — its current facts and the Optimize button right
// where the user is looking. The run goes through the shared
// pipeline (services/imageOptimizer); the result replaces this
// section's content in place, so the confirmation is permanent,
// never a toast that disappears.
import React, { useState } from "react";
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Loader2,
  Zap,
} from "lucide-react";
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

/** "PNG · 4.2 MB · 4000 × 3000" — one side of a conversion. Parts the
 *  record does not carry (older records) are simply left out. */
const fileFacts = (
  format?: string,
  size?: number,
  width?: number,
  height?: number,
): string =>
  [
    format ? formatWord(format) : null,
    size !== undefined ? formatSize(size) : null,
    width && height ? `${width} × ${height}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

const formatWord = (format: string): string => {
  const word = format.toLowerCase();
  return word === "jpg" || word === "jpeg"
    ? "JPG"
    : word === "webp"
      ? "WebP"
      : word.toUpperCase();
};

const OPTIMIZABLE_MIMES = ["image/jpeg", "image/png", "image/webp", "image/avif"];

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
    | {
        status?: string;
        originalSize?: number;
        originalFormat?: string;
        originalWidth?: number;
        originalHeight?: number;
        convertedSize?: number;
        convertedFormat?: string;
        convertedWidth?: number;
        convertedHeight?: number;
        savedPercent?: number;
        at?: string;
      }
    | undefined;
  const optimizable = OPTIMIZABLE_MIMES.includes(record.mimeType || "");
  const when = opt?.at ? new Date(opt.at).toLocaleDateString() : "";
  const currentFacts = fileFacts(
    record.extension ||
      (record.mimeType ? String(record.mimeType).split("/")[1] : undefined),
    record.size,
    record.dimensions?.width,
    record.dimensions?.height,
  );

  const runOptimize = async () => {
    if (running) return;
    setRunning(true);
    setFailed(false);
    const result = await optimizeExistingMedia(record);
    setRunning(false);
    if (result.outcome === "optimized" || result.outcome === "optimal") {
      if (result.record) onChanged(result.record as MediaRecord);
    } else {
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
              <p className="flex flex-wrap items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]">
                {t("Optimized")}
                {typeof opt.savedPercent === "number" && opt.savedPercent > 0 && (
                  <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-600">
                    −{opt.savedPercent}%
                  </span>
                )}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <span className="text-[var(--text-muted)] line-through">
                  {fileFacts(
                    opt.originalFormat,
                    opt.originalSize,
                    opt.originalWidth,
                    opt.originalHeight,
                  ) || t("Original size {size}").replace("{size}", formatSize(opt.originalSize))}
                </span>
                <ArrowRight size={13} className="shrink-0 text-[var(--text-muted)]" />
                <span className="font-bold text-emerald-600">
                  {fileFacts(
                    opt.convertedFormat,
                    opt.convertedSize ?? record.size,
                    opt.convertedWidth ?? record.dimensions?.width,
                    opt.convertedHeight ?? record.dimensions?.height,
                  )}
                </span>
              </div>
              {when && (
                <p className="mt-1 text-[11px] text-[var(--text-muted)]">{when}</p>
              )}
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
              {opt.convertedFormat ? (
                <>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                    <span className="font-medium text-[var(--text-soft)]">
                      {fileFacts(
                        opt.originalFormat,
                        opt.originalSize ?? record.size,
                        opt.originalWidth ?? record.dimensions?.width,
                        opt.originalHeight ?? record.dimensions?.height,
                      )}
                    </span>
                    <ArrowRight size={13} className="shrink-0 text-[var(--text-muted)]" />
                    <span className="text-[var(--text-muted)]">
                      {fileFacts(
                        opt.convertedFormat,
                        opt.convertedSize,
                        opt.convertedWidth,
                        opt.convertedHeight,
                      )}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-[var(--text-muted)]">
                    {t("The converted file was not smaller, so the original is kept — format and size stay as they are.")}
                    {when ? ` · ${when}` : ""}
                  </p>
                </>
              ) : (
                <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                  {t("Checked: {facts} — it cannot get smaller, so the original is kept.").replace(
                    "{facts}",
                    fileFacts(
                      opt.originalFormat,
                      opt.originalSize ?? record.size,
                      opt.originalWidth ?? record.dimensions?.width,
                      opt.originalHeight ?? record.dimensions?.height,
                    ) || currentFacts,
                  )}
                  {when ? ` · ${when}` : ""}
                </p>
              )}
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
                {currentFacts ? ` ${currentFacts}` : ""}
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
        {Array.isArray(record.optimizationHistory) &&
          record.optimizationHistory.length > 0 && (
            <div className="mt-4 border-t border-dashed border-[var(--border)] pt-3">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                {t("Optimization history")}
              </p>
              <ul className="mt-2 flex flex-col gap-2">
                {[...record.optimizationHistory]
                  .reverse()
                  .map((entry: Record<string, unknown>, index: number) => (
                    <li
                      key={index}
                      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
                    >
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          entry.status === "optimized"
                            ? "bg-emerald-500/10 text-emerald-600"
                            : "bg-[var(--background)] text-[var(--text-soft)]"
                        }`}
                      >
                        {entry.status === "optimized"
                          ? `${t("Optimized")} −${entry.savedPercent ?? 0}%`
                          : t("Already optimal")}
                      </span>
                      <span className="text-[var(--text-muted)] line-through">
                        {fileFacts(
                          entry.originalFormat as string,
                          entry.originalSize as number,
                          entry.originalWidth as number,
                          entry.originalHeight as number,
                        )}
                      </span>
                      <ArrowRight size={12} className="shrink-0 text-[var(--text-muted)]" />
                      <span className="font-medium text-[var(--text)]">
                        {fileFacts(
                          entry.convertedFormat as string,
                          entry.convertedSize as number,
                          entry.convertedWidth as number,
                          entry.convertedHeight as number,
                        )}
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)]">
                        {typeof entry.quality === "number"
                          ? `${t("Quality")} ${Math.round(entry.quality * 100)} · `
                          : ""}
                        {entry.at
                          ? new Date(entry.at as string).toLocaleDateString()
                          : ""}
                      </span>
                    </li>
                  ))}
              </ul>
            </div>
          )}
      </DetailSectionCard>
    </section>
  );
}
