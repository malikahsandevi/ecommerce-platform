"use client";

// components/models/OptimizerStudio.tsx
//
// The Image Optimization Studio: a complete workspace for optimizing
// media images with full control — analysis, format, quality,
// dimensions, preview/comparison, batch processing, approval, and
// verified save back to the same media records.
//
// Workflow (owner's spec, 2026-12-11): select/upload → analyze →
// choose settings → press Optimize (never automatic) → preview and
// compare → approve → upload to Cloudinary → backend verifies and
// replaces the asset behind the same record → library shows the new
// state and the run joins the record's optimization history.
//
// Processing runs in a Web Worker (OffscreenCanvas) with a
// main-thread fallback; see services/imageOptimizer.ts. Results are
// browser-side until Save — nothing is reported as stored before the
// backend confirms it.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Columns2,
  Image as ImageIcon,
  Library,
  Loader2,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
  Zap,
  ZoomIn,
} from "lucide-react";
import { useLanguage } from "@/services/i18n";
import { RowCheckbox } from "@/components/ui/RowCheckbox";
import { mediaService, purposeFromAssetUrl } from "@/services/resourceRegistry";
import { toast } from "@/components/ui/Toast";
import {
  analyzeImage,
  avifEncodeSupported,
  DEFAULT_SETTINGS,
  processImageWithSettings,
  processedNameFor,
  type ImageAnalysis,
  type OptimizeSettings,
  type StudioProcessResult,
} from "@/services/imageOptimizer";

type ItemStatus =
  | "analyzing"
  | "ready"
  | "processing"
  | "optimized"
  | "optimal"
  | "failed"
  | "skipped"
  | "saving"
  | "saved";

interface StudioItem {
  key: string;
  source: "upload" | "library";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  record?: any;
  file: File;
  previewUrl: string;
  analysis?: ImageAnalysis | null;
  status: ItemStatus;
  result?: StudioProcessResult;
  resultUrl?: string;
  error?: string;
  approved: boolean;
}

const formatBytes = (bytes?: number): string => {
  if (bytes === undefined || bytes === null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const formatLabel = (mime?: string): string => {
  const map: Record<string, string> = {
    "image/jpeg": "JPG",
    "image/png": "PNG",
    "image/webp": "WebP",
    "image/avif": "AVIF",
    "image/gif": "GIF",
    "image/svg+xml": "SVG",
  };
  return map[mime || ""] || (mime || "—").replace("image/", "").toUpperCase();
};

const PROCESSABLE = ["image/jpeg", "image/png", "image/webp", "image/avif"];

let keySeq = 0;
const nextKey = () => `studio-${(keySeq += 1)}-${Date.now()}`;

export default function OptimizerStudio() {
  const { t } = useLanguage();
  const [items, setItems] = useState<StudioItem[]>([]);
  const [settings, setSettings] = useState<OptimizeSettings>({ ...DEFAULT_SETTINGS });
  const [skipOptimized, setSkipOptimized] = useState(false);
  const [avifOk, setAvifOk] = useState<boolean | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [compareKey, setCompareKey] = useState<string | null>(null);
  const cancelRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    avifEncodeSupported().then(setAvifOk);
  }, []);

  // Release object URLs when the studio unmounts.
  const itemsRef = useRef<StudioItem[]>([]);
  itemsRef.current = items;
  useEffect(
    () => () => {
      itemsRef.current.forEach((item) => {
        URL.revokeObjectURL(item.previewUrl);
        if (item.resultUrl) URL.revokeObjectURL(item.resultUrl);
      });
    },
    [],
  );

  const patchItem = useCallback((key: string, patch: Partial<StudioItem>) => {
    setItems((prev) => prev.map((it) => (it.key === key ? { ...it, ...patch } : it)));
  }, []);

  const addFiles = useCallback(
    async (
      entries: { file: File; source: "upload" | "library"; record?: StudioItem["record"] }[],
    ) => {
      const fresh: StudioItem[] = entries.map((entry) => ({
        key: nextKey(),
        source: entry.source,
        record: entry.record,
        file: entry.file,
        previewUrl: URL.createObjectURL(entry.file),
        status: "analyzing",
        approved: true,
      }));
      setItems((prev) => [...prev, ...fresh]);
      for (const item of fresh) {
        const analysis = await analyzeImage(item.file);
        let status: ItemStatus = "ready";
        let error: string | undefined;
        if (!PROCESSABLE.includes(item.file.type)) {
          status = "skipped";
          error =
            item.file.type === "image/svg+xml"
              ? t("SVG is a vector — there is nothing to compress.")
              : item.file.type === "image/gif"
                ? t("GIF images are not processed — animation would be lost.")
                : t("This format cannot be processed.");
        } else if (analysis?.animated) {
          status = "skipped";
          error = t("Animated image — processing would flatten it to one frame.");
        } else if (
          skipOptimized &&
          item.record?.optimization?.status
        ) {
          status = "skipped";
          error = t("Already optimized — skipped by your setting.");
        }
        patchItem(item.key, { analysis, status, error });
      }
    },
    [patchItem, skipOptimized, t],
  );

  const onUploadFiles = (files: FileList | null) => {
    if (!files?.length) return;
    const images = [...files].filter((f) => f.type.startsWith("image/"));
    if (images.length < files.length) {
      toast.info(t("Only image files were added."));
    }
    void addFiles(images.map((file) => ({ file, source: "upload" as const })));
  };

  const removeItem = (key: string) => {
    setItems((prev) => {
      const item = prev.find((it) => it.key === key);
      if (item) {
        URL.revokeObjectURL(item.previewUrl);
        if (item.resultUrl) URL.revokeObjectURL(item.resultUrl);
      }
      return prev.filter((it) => it.key !== key);
    });
  };

  const clearAll = () => {
    items.forEach((item) => {
      URL.revokeObjectURL(item.previewUrl);
      if (item.resultUrl) URL.revokeObjectURL(item.resultUrl);
    });
    setItems([]);
    setProgress(null);
  };

  /** Settings changed → previous results no longer describe the
   *  output; processed items go back to Ready (saved ones stay). */
  const updateSettings = (patch: Partial<OptimizeSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    setItems((prev) =>
      prev.map((it) => {
        if (it.status === "optimized" || it.status === "optimal" || it.status === "failed") {
          if (it.resultUrl) URL.revokeObjectURL(it.resultUrl);
          return { ...it, status: "ready", result: undefined, resultUrl: undefined, error: undefined };
        }
        return it;
      }),
    );
  };

  const processOne = useCallback(
    async (item: StudioItem): Promise<void> => {
      patchItem(item.key, { status: "processing", error: undefined });
      const result = await processImageWithSettings(item.file, settings);
      if (!result) {
        patchItem(item.key, {
          status: "failed",
          error: t("Processing failed in this browser."),
        });
        return;
      }
      patchItem(item.key, {
        status: result.smaller ? "optimized" : "optimal",
        result,
        resultUrl: URL.createObjectURL(result.blob),
        approved: true,
      });
    },
    [patchItem, settings, t],
  );

  const runOptimization = async () => {
    const work = items.filter(
      (it) => it.status === "ready" || it.status === "failed",
    );
    if (!work.length || running) return;
    cancelRef.current = false;
    setRunning(true);
    setProgress({ done: 0, total: work.length });
    let done = 0;
    let index = 0;
    // Two at a time: fast batch, bounded memory.
    const lane = async () => {
      while (index < work.length && !cancelRef.current) {
        const item = work[index];
        index += 1;
        await processOne(item);
        done += 1;
        setProgress({ done, total: work.length });
      }
    };
    await Promise.all([lane(), lane()]);
    setRunning(false);
  };

  const saveOne = useCallback(
    async (item: StudioItem): Promise<boolean> => {
      if (!item.result || (item.status !== "optimized" && item.status !== "optimal")) {
        return false;
      }
      patchItem(item.key, { status: "saving", error: undefined });
      try {
        const { result } = item;
        if (item.source === "library" && item.record) {
          const id = String(item.record._id || item.record.id);
          if (item.status === "optimized") {
            const optimizedFile = new File(
              [result.blob],
              processedNameFor(item.file.name, result.targetMime),
              { type: result.targetMime },
            );
            const uploaded = await mediaService.uploadAsset(
              optimizedFile,
              purposeFromAssetUrl(item.record.url),
            );
            const updated = await mediaService.replaceFile(id, {
              url: uploaded.secure_url,
              publicId: uploaded.public_id,
              cloudName: uploaded.cloudName,
              entry: uploaded.entry,
              size: uploaded.bytes,
              mimeType: result.targetMime,
              format: uploaded.format,
              dimensions:
                uploaded.width && uploaded.height
                  ? { width: uploaded.width, height: uploaded.height }
                  : undefined,
              filename:
                String(uploaded.public_id || "").split("/").pop() || undefined,
              optimizationQuality: result.qualityUsed,
            });
            patchItem(item.key, { status: "saved", record: updated });
          } else {
            const updated = await mediaService.markOptimal(
              id,
              {
                format: result.targetMime.split("/")[1] || "",
                size: result.blob.size,
                width: result.width,
                height: result.height,
              },
              result.qualityUsed,
            );
            patchItem(item.key, { status: "saved", record: updated });
          }
        } else {
          // New upload: the processed file (or the original, when
          // already optimal) becomes a new library record carrying
          // its verified optimization outcome.
          const isOptimized = item.status === "optimized";
          const fileToSave = isOptimized
            ? new File(
                [result.blob],
                processedNameFor(item.file.name, result.targetMime),
                { type: result.targetMime },
              )
            : item.file;
          const created = await mediaService.upload({
            file: fileToSave,
            title: item.file.name,
            altText: item.file.name,
            status: "published",
            optimization: isOptimized
              ? {
                  outcome: "optimized",
                  originalSize: item.file.size,
                  originalFormat: item.file.type.split("/")[1] || undefined,
                  originalWidth: result.sourceWidth,
                  originalHeight: result.sourceHeight,
                  quality: result.qualityUsed,
                }
              : {
                  outcome: "optimal",
                  attemptedFormat: result.targetMime.split("/")[1] || undefined,
                  attemptedSize: result.blob.size,
                  attemptedWidth: result.width,
                  attemptedHeight: result.height,
                  quality: result.qualityUsed,
                },
          });
          patchItem(item.key, { status: "saved", record: created, source: "library" });
        }
        return true;
      } catch (error) {
        patchItem(item.key, {
          status: item.result.smaller ? "optimized" : "optimal",
          error:
            error instanceof Error
              ? error.message
              : t("Save failed — the existing file is unchanged."),
        });
        return false;
      }
    },
    [patchItem, t],
  );

  const saveAllApproved = async () => {
    const work = items.filter(
      (it) =>
        it.approved && (it.status === "optimized" || it.status === "optimal"),
    );
    if (!work.length || savingAll) return;
    setSavingAll(true);
    let saved = 0;
    for (const item of work) {
      // Sequential saves: each replacement is verified by the
      // backend before the next begins; a failure leaves that
      // record's existing file untouched and the rest still save.
      if (await saveOne(item)) saved += 1;
    }
    setSavingAll(false);
    if (saved === work.length) {
      toast.success(
        t("{count} images saved.").replace("{count}", String(saved)),
      );
    } else {
      toast.info(
        t("{saved} of {total} images saved — check the failed cards.")
          .replace("{saved}", String(saved))
          .replace("{total}", String(work.length)),
      );
    }
  };

  const summary = useMemo(() => {
    const optimized = items.filter((it) => it.status === "optimized" || (it.status === "saved" && it.result?.smaller));
    const optimal = items.filter((it) => it.status === "optimal" || (it.status === "saved" && it.result && !it.result.smaller));
    const failed = items.filter((it) => it.status === "failed");
    const processed = items.filter((it) => it.result);
    const originalTotal = processed.reduce((sum, it) => sum + it.file.size, 0);
    const finalTotal = processed.reduce(
      (sum, it) => sum + (it.result?.smaller ? it.result.blob.size : it.file.size),
      0,
    );
    return {
      total: items.length,
      optimized: optimized.length,
      optimal: optimal.length,
      failed: failed.length,
      originalTotal,
      finalTotal,
      savedPct:
        originalTotal > 0 && finalTotal < originalTotal
          ? Math.round((1 - finalTotal / originalTotal) * 100)
          : 0,
      readyToSave: items.filter(
        (it) => it.approved && (it.status === "optimized" || it.status === "optimal"),
      ).length,
    };
  }, [items]);

  const compareItem = items.find((it) => it.key === compareKey) || null;

  const formatOptions: { value: OptimizeSettings["format"]; label: string; note: string; disabled?: boolean }[] = [
    { value: "webp", label: "WebP", note: t("Recommended for web images. Keeps transparency.") },
    {
      value: "avif",
      label: "AVIF",
      note:
        avifOk === false
          ? t("This browser cannot encode AVIF.")
          : t("Smallest files. Keeps transparency."),
      disabled: avifOk === false,
    },
    { value: "jpeg", label: "JPEG", note: t("For photographs. No transparency — flattened on white.") },
    { value: "png", label: "PNG", note: t("Lossless. Keeps transparency. Larger files.") },
    { value: "original", label: t("Original"), note: t("Keep each image's own format.") },
  ];

  const qualityOptions: { value: OptimizeSettings["qualityMode"]; label: string; note: string }[] = [
    { value: "auto", label: t("Auto"), note: t("Highest quality that makes the file smaller.") },
    { value: "high", label: t("High quality"), note: "90" },
    { value: "balanced", label: t("Balanced"), note: "82" },
    { value: "maximum", label: t("Maximum compression"), note: "72" },
    { value: "custom", label: t("Custom"), note: t("Your slider value.") },
  ];

  const chip = (active: boolean, disabled = false) =>
    `rounded-lg border px-2.5 py-1.5 text-xs transition-all ${
      active
        ? "border-[var(--primary)] bg-[var(--primary)] font-semibold text-white"
        : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-soft)]"
    } ${disabled ? "cursor-not-allowed opacity-40" : ""}`;

  const sectionTitle = (text: string) => (
    <h3 className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
      {text}
    </h3>
  );

  const renderSettings = () => (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        {sectionTitle(t("Output format"))}
        <div className="flex flex-wrap gap-1.5">
          {formatOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              disabled={option.disabled}
              onClick={() => updateSettings({ format: option.value })}
              className={chip(settings.format === option.value, option.disabled)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <p className="text-[11px] leading-snug text-[var(--text-muted)]">
          {formatOptions.find((o) => o.value === settings.format)?.note}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        {sectionTitle(t("Quality"))}
        <div className="flex flex-wrap gap-1.5">
          {qualityOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => updateSettings({ qualityMode: option.value })}
              className={chip(settings.qualityMode === option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        {settings.qualityMode === "custom" ? (
          <div className="flex items-center gap-3">
            <QualitySlider
              value={settings.customQuality}
              onChange={(customQuality) => updateSettings({ customQuality })}
              ariaLabel={t("Custom quality")}
            />
            <span className="w-10 text-right text-sm font-bold text-[var(--text)]">
              {settings.customQuality}
            </span>
          </div>
        ) : (
          <p className="text-[11px] leading-snug text-[var(--text-muted)]">
            {qualityOptions.find((o) => o.value === settings.qualityMode)?.note}
            {settings.qualityMode !== "auto" &&
              ` — ${t("fixed quality; if the result is not smaller, the original is kept.")}`}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        {sectionTitle(t("Dimensions"))}
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => updateSettings({ dimensionMode: "original" })}
            className={chip(settings.dimensionMode === "original")}
          >
            {t("Original size")}
          </button>
          {[2560, 1920, 1600, 1200, 800].map((edge) => (
            <button
              key={edge}
              type="button"
              onClick={() =>
                updateSettings({ dimensionMode: "max-edge", maxLongEdge: edge })
              }
              className={chip(
                settings.dimensionMode === "max-edge" && settings.maxLongEdge === edge,
              )}
            >
              {t("Max")} {edge}px
            </button>
          ))}
          <button
            type="button"
            onClick={() => updateSettings({ dimensionMode: "custom" })}
            className={chip(settings.dimensionMode === "custom")}
          >
            {t("Custom")}
          </button>
        </div>
        {settings.dimensionMode === "custom" && (
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-[var(--text-soft)]">
              {t("Width")}
              <input
                type="number"
                min={1}
                value={settings.customWidth ?? ""}
                onChange={(e) =>
                  updateSettings({
                    customWidth: e.target.value ? Number(e.target.value) : undefined,
                  })
                }
                className="w-20 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-xs text-[var(--text)]"
              />
            </label>
            <label className="flex items-center gap-1.5 text-xs text-[var(--text-soft)]">
              {t("Height")}
              <input
                type="number"
                min={1}
                value={settings.customHeight ?? ""}
                onChange={(e) =>
                  updateSettings({
                    customHeight: e.target.value ? Number(e.target.value) : undefined,
                  })
                }
                className="w-20 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-xs text-[var(--text)]"
              />
            </label>
            <OptionCheckbox
              checked={settings.lockAspect}
              onChange={(lockAspect) => updateSettings({ lockAspect })}
              label={t("Keep aspect ratio")}
            />
          </div>
        )}
        <p className="text-[11px] leading-snug text-[var(--text-muted)]">
          {t("Images are never enlarged.")}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        {sectionTitle(t("Advanced"))}
        <OptionCheckbox
          checked={settings.preserveTransparency}
          onChange={(preserveTransparency) => updateSettings({ preserveTransparency })}
          label={t("Preserve transparency")}
          justifyBetween
        />
        <OptionCheckbox
          checked={skipOptimized}
          onChange={setSkipOptimized}
          label={t("Skip images that are already optimized")}
          justifyBetween
        />
        <p className="text-[11px] leading-snug text-[var(--text-muted)]">
          {t("Metadata (EXIF) is always stripped by the encoder — that is part of the saving.")}
        </p>
      </div>

      <button
        type="button"
        disabled={running || !items.some((it) => it.status === "ready" || it.status === "failed")}
        onClick={runOptimization}
        className="flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--primary)] px-4 py-3 text-sm font-semibold text-white transition-all hover:bg-[var(--primary-dark)] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {running ? (
          <Loader2 size={16} className="animate-spin" />
        ) : (
          <Zap size={16} className="fill-current" />
        )}
        {running && progress
          ? `${t("Optimizing…")} ${progress.done}/${progress.total}`
          : t("Optimize images")}
      </button>
      {running && (
        <button
          type="button"
          onClick={() => {
            cancelRef.current = true;
          }}
          className="w-full rounded-xl border border-[var(--border)] px-4 py-2 text-xs font-semibold text-[var(--text-soft)]"
        >
          {t("Cancel pending")}
        </button>
      )}
      {progress && !running && (
        <div className="h-1.5 overflow-hidden rounded-full bg-[var(--border)]">
          <div
            className="h-full bg-[var(--primary)] transition-all"
            style={{
              width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%`,
            }}
          />
        </div>
      )}
    </div>
  );

  const statusBadge = (item: StudioItem) => {
    const map: Record<ItemStatus, { label: string; cls: string }> = {
      analyzing: { label: t("Analyzing…"), cls: "bg-[var(--background)] text-[var(--text-muted)]" },
      ready: { label: t("Ready to optimize"), cls: "bg-[var(--background)] text-[var(--text-soft)]" },
      processing: { label: t("Optimizing…"), cls: "bg-[var(--primary)]/10 text-[var(--primary)]" },
      optimized: { label: t("Ready to save"), cls: "bg-emerald-500/10 text-emerald-600" },
      optimal: { label: t("Already optimal"), cls: "bg-[var(--background)] text-[var(--text-soft)]" },
      failed: { label: t("Failed"), cls: "bg-red-500/10 text-red-500" },
      skipped: { label: t("Skipped"), cls: "bg-[var(--background)] text-[var(--text-muted)]" },
      saving: { label: t("Saving…"), cls: "bg-[var(--primary)]/10 text-[var(--primary)]" },
      saved: { label: t("Saved"), cls: "bg-emerald-500/10 text-emerald-600" },
    };
    const badge = map[item.status];
    return (
      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${badge.cls}`}>
        {badge.label}
      </span>
    );
  };

  const renderCard = (item: StudioItem) => {
    const a = item.analysis;
    const r = item.result;
    const savedPct =
      r && r.smaller
        ? Math.round((1 - r.blob.size / item.file.size) * 100)
        : null;
    return (
      <div
        key={item.key}
        className="flex flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]"
      >
        <div className="relative aspect-[4/3] bg-[var(--background)]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={item.resultUrl || item.previewUrl}
            alt={item.file.name}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-contain"
          />
          <button
            type="button"
            onClick={() => removeItem(item.key)}
            aria-label={t("Remove")}
            className="absolute right-2 top-2 rounded-full bg-black/50 p-1.5 text-white transition-colors hover:bg-red-500"
          >
            <Trash2 size={13} />
          </button>
          <span className="absolute left-2 top-2">{statusBadge(item)}</span>
          {item.status === "processing" && (
            <span className="absolute inset-0 flex items-center justify-center bg-black/30">
              <Loader2 size={26} className="animate-spin text-white" />
            </span>
          )}
        </div>

        <div className="flex flex-1 flex-col gap-2 p-3 text-xs">
          <p className="truncate font-semibold text-[var(--text)]" title={item.file.name}>
            {item.file.name}
          </p>

          {a ? (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--text-muted)]">{t("Format")}</dt>
                <dd className="whitespace-nowrap font-medium text-[var(--text)]">{formatLabel(a.mimeType)}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--text-muted)]">{t("Size")}</dt>
                <dd className="whitespace-nowrap font-medium text-[var(--text)]">{formatBytes(a.sizeBytes)}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--text-muted)]">{t("Dimensions")}</dt>
                <dd className="whitespace-nowrap font-medium text-[var(--text)]">
                  {a.width ? `${a.width} × ${a.height}` : "—"}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--text-muted)]">{t("Aspect ratio")}</dt>
                <dd className="whitespace-nowrap font-medium text-[var(--text)]">{a.aspectRatio}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--text-muted)]">{t("Transparency")}</dt>
                <dd className="whitespace-nowrap font-medium text-[var(--text)]">
                  {a.hasTransparency === null ? "—" : a.hasTransparency ? t("Yes") : t("No")}
                </dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-[var(--text-muted)]">{t("Type")}</dt>
                <dd className="whitespace-nowrap font-medium capitalize text-[var(--text)]">{t(a.category)}</dd>
              </div>
            </dl>
          ) : (
            <p className="text-[11px] text-[var(--text-muted)]">{t("Analyzing…")}</p>
          )}

          {item.record?.optimization?.status && item.status !== "saved" && (
            <p className="text-[11px] text-[var(--text-muted)]">
              {item.record.optimization.status === "optimized"
                ? t("Library state: Optimized −{pct}%").replace(
                    "{pct}",
                    String(item.record.optimization.savedPercent ?? 0),
                  )
                : t("Library state: Already optimal")}
            </p>
          )}

          {r && (item.status === "optimized" || item.status === "optimal" || item.status === "saved" || item.status === "saving") && (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--background)] p-2.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-[var(--text-muted)] line-through">
                  {formatLabel(item.file.type)} · {formatBytes(item.file.size)}
                  {a?.width ? ` · ${a.width} × ${a.height}` : ""}
                </span>
                <ArrowRight size={13} className="shrink-0 text-[var(--text-muted)]" />
                <span className={r.smaller ? "font-bold text-emerald-600" : "font-medium text-[var(--text-soft)]"}>
                  {formatLabel(r.targetMime)} · {formatBytes(r.blob.size)} · {r.width} × {r.height}
                </span>
                {savedPct !== null && (
                  <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-600">
                    −{savedPct}%
                  </span>
                )}
              </div>
              <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                {r.qualityUsed
                  ? `${t("Quality")} ${Math.round(r.qualityUsed * 100)} · `
                  : ""}
                {r.smaller
                  ? item.status === "saved"
                    ? t("Saved to the library — same record, verified by the server.")
                    : t("Ready to save. Nothing is stored until you save.")
                  : t("The converted file was not smaller, so the original is kept — format and size stay as they are.")}
              </p>
            </div>
          )}

          {item.error && (
            <p className="flex items-start gap-1.5 text-[11px] text-red-500">
              <AlertTriangle size={13} className="mt-0.5 shrink-0" />
              {item.error}
            </p>
          )}

          <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-1">
            {r && item.resultUrl && (
              <button
                type="button"
                onClick={() => setCompareKey(item.key)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-soft)]"
              >
                <Columns2 size={13} /> {t("Compare")}
              </button>
            )}
            {item.status === "failed" && (
              <button
                type="button"
                onClick={() => void processOne(item)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-soft)]"
              >
                <RotateCcw size={13} /> {t("Retry")}
              </button>
            )}
            {(item.status === "optimized" || item.status === "optimal") && (
              <>
                <span className="text-[11px] font-medium">
                  <OptionCheckbox
                    checked={item.approved}
                    onChange={(approved) => patchItem(item.key, { approved })}
                    label={t("Approve")}
                  />
                </span>
                <button
                  type="button"
                  onClick={() => void saveOne(item)}
                  className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-[var(--primary)] px-2.5 py-1.5 text-[11px] font-semibold text-white"
                >
                  <Save size={13} /> {t("Save")}
                </button>
              </>
            )}
            {item.status === "saved" && (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-600">
                <CheckCircle2 size={14} /> {t("Saved")}
              </span>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Header + source actions */}
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 text-sm font-bold text-[var(--text)]">
            <SlidersHorizontal size={16} className="text-[var(--primary)]" />
            {t("Image Optimization Studio")}
          </h2>
          <p className="mt-0.5 text-[11px] leading-snug text-[var(--text-muted)]">
            {t("Analyze, optimize, compare and approve — nothing runs or saves automatically.")}
          </p>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            onUploadFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--primary)] px-3 py-2 text-xs font-semibold text-white"
        >
          <Upload size={14} /> {t("Upload images")}
        </button>
        <button
          type="button"
          onClick={() => setPickerOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] px-3 py-2 text-xs font-semibold text-[var(--text-soft)]"
        >
          <Library size={14} /> {t("Select from library")}
        </button>
        {items.length > 0 && (
          <button
            type="button"
            onClick={clearAll}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--border)] px-3 py-2 text-xs font-semibold text-[var(--text-soft)]"
          >
            <Trash2 size={14} /> {t("Clear all")}
          </button>
        )}
      </div>

      <div className="grid gap-3 lg:grid-cols-[300px_1fr]">
        {/* Settings */}
        <div className="h-fit rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:sticky lg:top-3">
          {renderSettings()}
        </div>

        {/* Queue + results */}
        <div className="flex min-w-0 flex-col gap-3">
          {items.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)] px-4 py-16 text-center">
              <ImageIcon size={32} className="text-[var(--text-muted)]" />
              <p className="text-sm font-semibold text-[var(--text)]">
                {t("No images yet")}
              </p>
              <p className="max-w-sm text-xs leading-snug text-[var(--text-muted)]">
                {t("Upload images or select them from the library. Each one is analyzed first — format, size, dimensions, transparency — then you choose the settings and press Optimize.")}
              </p>
            </div>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {items.map(renderCard)}
              </div>

              {/* Batch summary */}
              <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
                  <span className="font-bold text-[var(--text)]">{t("Batch summary")}</span>
                  <span className="text-[var(--text-soft)]">
                    {t("Total")}: <b className="text-[var(--text)]">{summary.total}</b>
                  </span>
                  <span className="text-[var(--text-soft)]">
                    {t("Optimized")}: <b className="text-emerald-600">{summary.optimized}</b>
                  </span>
                  <span className="text-[var(--text-soft)]">
                    {t("Already optimal")}: <b className="text-[var(--text)]">{summary.optimal}</b>
                  </span>
                  <span className="text-[var(--text-soft)]">
                    {t("Failed")}: <b className="text-red-500">{summary.failed}</b>
                  </span>
                  {summary.originalTotal > 0 && (
                    <span className="text-[var(--text-soft)]">
                      {formatBytes(summary.originalTotal)} →{" "}
                      <b className="text-emerald-600">{formatBytes(summary.finalTotal)}</b>
                      {summary.savedPct > 0 && (
                        <span className="ml-1.5 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-600">
                          −{summary.savedPct}%
                        </span>
                      )}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={savingAll || summary.readyToSave === 0}
                    onClick={saveAllApproved}
                    className="ml-auto inline-flex items-center gap-1.5 rounded-xl bg-[var(--primary)] px-3 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {savingAll ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Save size={14} />
                    )}
                    {t("Save approved")} ({summary.readyToSave})
                  </button>
                </div>
                <p className="mt-2 text-[11px] text-[var(--text-muted)]">
                  {t("Results live in this browser until saved. Saving uploads to Cloudinary and the server verifies the stored file before the record is updated — the record and all its product/category/brand links stay the same.")}
                </p>
              </div>
            </>
          )}
        </div>
      </div>

      {pickerOpen && (
        <LibraryPicker
          onClose={() => setPickerOpen(false)}
          onPick={async (records) => {
            setPickerOpen(false);
            const entries: { file: File; source: "library"; record: StudioItem["record"] }[] = [];
            for (const record of records) {
              try {
                const res = await fetch(record.url);
                if (!res.ok) throw new Error("fetch failed");
                const blob = await res.blob();
                const name =
                  record.originalName || record.filename || `image-${record._id}`;
                entries.push({
                  file: new File([blob], name, {
                    type: blob.type || record.mimeType || "image/png",
                  }),
                  source: "library",
                  record,
                });
              } catch {
                toast.info(
                  t("Could not load {name} from storage.").replace(
                    "{name}",
                    record.originalName || record.filename || "",
                  ),
                );
              }
            }
            if (entries.length) void addFiles(entries);
          }}
        />
      )}

      {compareItem && compareItem.result && compareItem.resultUrl && (
        <CompareModal item={compareItem} onClose={() => setCompareKey(null)} />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Library picker: search + multi-select from the media library.      */
/* ------------------------------------------------------------------ */

function LibraryPicker({
  onClose,
  onPick,
}: {
  onClose: () => void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onPick: (records: any[]) => void;
}) {
  const { t } = useLanguage();
  const [query, setQuery] = useState("");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [records, setRecords] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const load = useCallback(async (q: string) => {
    setLoading(true);
    try {
      const rows = await mediaService.search(q, 60);
      setRecords(
        rows.filter((r: { mimeType?: string }) =>
          String(r.mimeType || "").startsWith("image/"),
        ),
      );
    } catch {
      setRecords([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load("");
  }, [load]);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]">
        <div className="flex items-center justify-between gap-3 border-b border-[var(--border)] p-3">
          <h3 className="text-sm font-bold">{t("Select from library")}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            className="rounded-full p-1.5 text-[var(--text-muted)] hover:bg-[var(--background)]"
          >
            <X size={16} />
          </button>
        </div>
        <div className="flex items-center gap-2 border-b border-[var(--border)] p-3">
          <Search size={15} className="shrink-0 text-[var(--text-muted)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void load(query);
            }}
            placeholder={t("Search media…")}
            className="flex-1 bg-transparent text-sm text-[var(--text)] outline-none"
          />
          <button
            type="button"
            onClick={() => void load(query)}
            className="rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text-soft)]"
          >
            {t("Search")}
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {loading ? (
            <p className="flex items-center justify-center gap-2 py-10 text-xs text-[var(--text-muted)]">
              <Loader2 size={15} className="animate-spin" /> {t("Loading…")}
            </p>
          ) : records.length === 0 ? (
            <p className="py-10 text-center text-xs text-[var(--text-muted)]">
              {t("No images found.")}
            </p>
          ) : (
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5">
              {records.map((record) => {
                const id = String(record._id || record.id);
                const isSelected = selected.has(id);
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => toggle(id)}
                    className={`relative overflow-hidden rounded-xl border-2 text-left ${
                      isSelected
                        ? "border-[var(--primary)]"
                        : "border-[var(--border)]"
                    }`}
                  >
                    <span className="block aspect-square bg-[var(--background)]">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={record.url}
                        alt={record.originalName || ""}
                        loading="lazy"
                        decoding="async"
                        className="h-full w-full object-cover"
                      />
                    </span>
                    {isSelected && (
                      <span className="absolute right-1.5 top-1.5 rounded-full bg-[var(--primary)] p-1 text-white">
                        <Check size={11} strokeWidth={3.5} />
                      </span>
                    )}
                    <span className="block truncate px-2 py-1.5 text-[10px] font-medium text-[var(--text-soft)]">
                      {record.originalName || record.filename || id}
                    </span>
                    {record.optimization?.status && (
                      <span className="absolute left-1.5 top-1.5 rounded-full bg-black/55 px-1.5 py-0.5 text-[9px] font-bold text-white">
                        {record.optimization.status === "optimized"
                          ? `−${record.optimization.savedPercent ?? 0}%`
                          : t("Optimal")}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-[var(--border)] p-3">
          <span className="text-xs text-[var(--text-muted)]">
            {t("{count} selected").replace("{count}", String(selected.size))}
          </span>
          <button
            type="button"
            disabled={selected.size === 0}
            onClick={() =>
              onPick(records.filter((r) => selected.has(String(r._id || r.id))))
            }
            className="rounded-xl bg-[var(--primary)] px-4 py-2 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t("Add to studio")}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

/* House custom controls (no browser-default controls): the quality
   slider and the option checkboxes render in the panel's own visual
   language — RowCheckbox for ticks, a pointer/keyboard slider with
   the primary track + thumb for quality. */
function QualitySlider({
  value,
  onChange,
  ariaLabel,
}: {
  value: number;
  onChange: (value: number) => void;
  ariaLabel: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const clamp = (n: number) => Math.min(100, Math.max(1, Math.round(n)));
  const fromPointer = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    onChange(clamp(1 + ((clientX - rect.left) / rect.width) * 99));
  };
  const pct = ((value - 1) / 99) * 100;
  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-valuemin={1}
      aria-valuemax={100}
      aria-valuenow={value}
      className="relative h-5 flex-1 cursor-pointer touch-none select-none outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] rounded-full"
      onPointerDown={(e) => {
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        fromPointer(e.clientX);
      }}
      onPointerMove={(e) => {
        if (e.buttons) fromPointer(e.clientX);
      }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 10 : 1;
        if (e.key === "ArrowRight" || e.key === "ArrowUp") { e.preventDefault(); onChange(clamp(value + step)); }
        else if (e.key === "ArrowLeft" || e.key === "ArrowDown") { e.preventDefault(); onChange(clamp(value - step)); }
        else if (e.key === "Home") { e.preventDefault(); onChange(1); }
        else if (e.key === "End") { e.preventDefault(); onChange(100); }
        else if (e.key === "PageUp") { e.preventDefault(); onChange(clamp(value + 10)); }
        else if (e.key === "PageDown") { e.preventDefault(); onChange(clamp(value - 10)); }
      }}
    >
      <span className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-[var(--border)]" />
      <span
        className="absolute left-0 top-1/2 h-1.5 -translate-y-1/2 rounded-full bg-[var(--primary)]"
        style={{ width: `${pct}%` }}
      />
      <span
        className="absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[var(--border)] bg-[var(--surface)] shadow"
        style={{ left: `${pct}%` }}
      />
    </div>
  );
}

function OptionCheckbox({
  checked,
  onChange,
  label,
  justifyBetween = false,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  justifyBetween?: boolean;
}) {
  return (
    <span
      className={`flex cursor-pointer items-center gap-2 text-xs text-[var(--text-soft)] ${justifyBetween ? "justify-between" : ""}`}
      onClick={() => onChange(!checked)}
    >
      {justifyBetween ? (
        <>
          {label}
          <RowCheckbox checked={checked} onChange={() => onChange(!checked)} ariaLabel={label} />
        </>
      ) : (
        <>
          <RowCheckbox checked={checked} onChange={() => onChange(!checked)} ariaLabel={label} />
          {label}
        </>
      )}
    </span>
  );
}

/* Before/after comparison: slider + side-by-side, fit/actual zoom.   */
/* ------------------------------------------------------------------ */

function CompareModal({
  item,
  onClose,
}: {
  item: StudioItem;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  const [mode, setMode] = useState<"slider" | "side">("slider");
  const [zoomActual, setZoomActual] = useState(false);
  const [split, setSplit] = useState(50);
  const frameRef = useRef<HTMLDivElement>(null);
  const r = item.result!;
  const savedPct = r.smaller
    ? Math.round((1 - r.blob.size / item.file.size) * 100)
    : 0;

  const onPointer = (clientX: number) => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect) return;
    setSplit(Math.min(100, Math.max(0, ((clientX - rect.left) / rect.width) * 100)));
  };

  const facts = (label: string, mime: string, size: number, w?: number, h?: number) => (
    <div className="flex-1 rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 text-xs">
      <p className="font-bold text-[var(--text)]">{label}</p>
      <p className="mt-1 text-[var(--text-soft)]">
        {formatLabel(mime)} · {formatBytes(size)}
        {w && h ? ` · ${w} × ${h}` : ""}
      </p>
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 backdrop-blur-sm">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)]">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] p-3">
          <h3 className="min-w-0 flex-1 truncate text-sm font-bold">
            {t("Compare")} — {item.file.name}
          </h3>
          <button
            type="button"
            onClick={() => setMode("slider")}
            className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold ${
              mode === "slider"
                ? "border-[var(--primary)] bg-[var(--primary)] text-white"
                : "border-[var(--border)] text-[var(--text-soft)]"
            }`}
          >
            {t("Slider")}
          </button>
          <button
            type="button"
            onClick={() => setMode("side")}
            className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold ${
              mode === "side"
                ? "border-[var(--primary)] bg-[var(--primary)] text-white"
                : "border-[var(--border)] text-[var(--text-soft)]"
            }`}
          >
            {t("Side by side")}
          </button>
          <button
            type="button"
            onClick={() => setZoomActual((z) => !z)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--text-soft)]"
          >
            <ZoomIn size={13} /> {zoomActual ? t("Fit to screen") : t("Actual size")}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            className="rounded-full p-1.5 text-[var(--text-muted)] hover:bg-[var(--background)]"
          >
            <X size={16} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto bg-[var(--background)] p-3">
          {mode === "slider" ? (
            <div
              ref={frameRef}
              className={`relative mx-auto select-none overflow-hidden rounded-xl ${
                zoomActual ? "w-max max-w-none" : "max-w-full"
              }`}
              style={zoomActual ? { width: r.sourceWidth } : undefined}
              onPointerDown={(e) => {
                (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
                onPointer(e.clientX);
              }}
              onPointerMove={(e) => {
                if (e.buttons) onPointer(e.clientX);
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img loading="lazy" decoding="async"
                src={item.previewUrl}
                alt={t("Original")}
                draggable={false}
                className={zoomActual ? "block max-w-none" : "block w-full"}
              />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img loading="lazy" decoding="async"
                src={item.resultUrl}
                alt={t("Optimized")}
                draggable={false}
                className={`absolute inset-0 h-full ${
                  zoomActual ? "max-w-none" : "w-full"
                } object-cover`}
                style={{ clipPath: `inset(0 0 0 ${split}%)` }}
              />
              <div
                className="absolute inset-y-0 w-0.5 bg-white shadow-[0_0_6px_rgba(0,0,0,0.6)]"
                style={{ left: `${split}%` }}
              />
              <span className="absolute left-2 top-2 rounded-full bg-black/55 px-2 py-0.5 text-[10px] font-bold text-white">
                {t("Original")}
              </span>
              <span className="absolute right-2 top-2 rounded-full bg-black/55 px-2 py-0.5 text-[10px] font-bold text-white">
                {t("Optimized")}
              </span>
            </div>
          ) : (
            <div className={`grid gap-3 ${zoomActual ? "grid-cols-1" : "sm:grid-cols-2"}`}>
              <figure className="overflow-auto rounded-xl">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img loading="lazy" decoding="async"
                  src={item.previewUrl}
                  alt={t("Original")}
                  className={zoomActual ? "max-w-none" : "w-full"}
                />
                <figcaption className="py-1.5 text-center text-[11px] font-semibold text-[var(--text-soft)]">
                  {t("Original")}
                </figcaption>
              </figure>
              <figure className="overflow-auto rounded-xl">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img loading="lazy" decoding="async"
                  src={item.resultUrl}
                  alt={t("Optimized")}
                  className={zoomActual ? "max-w-none" : "w-full"}
                />
                <figcaption className="py-1.5 text-center text-[11px] font-semibold text-[var(--text-soft)]">
                  {t("Optimized")}
                </figcaption>
              </figure>
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-3 border-t border-[var(--border)] p-3">
          {facts(t("Original"), item.file.type, item.file.size, r.sourceWidth, r.sourceHeight)}
          {facts(t("Optimized"), r.targetMime, r.blob.size, r.width, r.height)}
          <div className="flex-1 rounded-xl border border-[var(--border)] bg-[var(--background)] p-3 text-xs">
            <p className="font-bold text-[var(--text)]">{t("Saved")}</p>
            <p className="mt-1 text-[var(--text-soft)]">
              {r.smaller ? (
                <>
                  <span className="font-bold text-emerald-600">−{savedPct}%</span>
                  {r.qualityUsed
                    ? ` · ${t("Quality")} ${Math.round(r.qualityUsed * 100)}`
                    : ""}
                </>
              ) : (
                t("Not smaller — the original is kept.")
              )}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
