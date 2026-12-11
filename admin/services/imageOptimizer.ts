// services/imageOptimizer.ts
//
// The image optimizer's engine, shared by the Media upload/edit
// panel (components/models/MediaHandler) and the Media library's
// Optimize actions (the detail popup's button and the bulk action).
// One pipeline everywhere: a canvas re-encode walking the quality
// ladder below, the long edge capped, and the never-grow rule — a processed
// file that is not smaller than the original is discarded and the
// original is kept.
import { mediaService, purposeFromAssetUrl } from "./resourceRegistry";

/**
 * The quality ladder the encoder walks. It is NOT 1.0, deliberately:
 * in Chrome a WebP quality of 1.0 switches the encoder into LOSSLESS
 * mode, whose output is several times LARGER than any lossy source
 * photo (measured: a 3.3 MB camera JPEG "converted" to a 10.9 MB
 * WebP). And a single fixed high quality (the old 0.95) is nearly as
 * useless on already-compressed images: the owner's 800×800, 94.6 KB
 * category JPEG came out of a 0.95 WebP encode at 138.3 KB — BIGGER —
 * so the never-grow rule kept the original and the optimizer
 * observably did nothing, again.
 *
 * A real optimizer (TinyPNG, Squoosh) adapts: it tries the highest
 * quality first and steps down until the output is genuinely smaller
 * than the source, keeping the FIRST (highest-quality) encode that
 * beats the original. Big camera files win at the top of the ladder;
 * tight web images step down to the 0.72–0.84 range where WebP is
 * still visually clean and finally smaller. Only when even the last
 * step cannot beat the original is the image truly already optimal,
 * and then the smallest attempt is reported so the user sees the
 * best the tool could do. PNG ignores quality (always lossless), so
 * it encodes once.
 */
export const QUALITY_LADDER = [0.92, 0.88, 0.84, 0.8, 0.76, 0.72];

/**
 * Long-edge cap for processed output, in pixels. Phone and camera
 * photos now run 4000px+, and no storefront slot displays anywhere
 * near that; capping the long edge at 2560px is what makes the size
 * win decisive on high-resolution photos and keeps the encode fast.
 * Images already smaller are never enlarged.
 */
export const MAX_DIMENSION = 2560;

/**
 * One processing run's full result: the processed blob AND the
 * conversion facts (source and output dimensions) — the caller
 * needs them to tell the from→to story truthfully ("PNG · 4000×3000
 * → WebP · 2560×1920"), which a bare blob cannot.
 */
export interface ProcessedImage {
  blob: Blob;
  sourceWidth: number;
  sourceHeight: number;
  width: number;
  height: number;
  /** The ladder quality that produced this blob (lossy targets). */
  quality?: number;
}

/**
 * Re-encodes an image through a canvas, walking QUALITY_LADDER until
 * the output is smaller than the source file (highest quality that
 * shrinks wins), shrinking the long edge to MAX_DIMENSION when the
 * source is larger. The export also strips embedded metadata (EXIF
 * and friends), which is part of the saving.
 */
export const canvasProcessImage = (
  file: File,
  targetMime: string,
): Promise<ProcessedImage | null> =>
  new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(
          1,
          MAX_DIMENSION / Math.max(img.naturalWidth, img.naturalHeight),
        );
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          URL.revokeObjectURL(url);
          resolve(null);
          return;
        }
        if (targetMime === "image/jpeg") {
          // JPEG has no alpha — flatten transparency onto white.
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const encode = (quality?: number): Promise<Blob | null> =>
          new Promise((done) => canvas.toBlob(done, targetMime, quality));
        void (async () => {
          try {
            const base = {
              sourceWidth: img.naturalWidth,
              sourceHeight: img.naturalHeight,
              width: canvas.width,
              height: canvas.height,
            };
            if (targetMime === "image/png") {
              const blob = await encode();
              resolve(blob ? { blob, ...base } : null);
              return;
            }
            // Walk the ladder: first encode that beats the source
            // file wins. Keep the smallest attempt so an
            // already-optimal verdict reports the best try.
            let smallest: ProcessedImage | null = null;
            for (const quality of QUALITY_LADDER) {
              const blob = await encode(quality);
              if (!blob) continue;
              const result: ProcessedImage = { blob, ...base, quality };
              if (!smallest || blob.size < smallest.blob.size) {
                smallest = result;
              }
              if (blob.size < file.size) {
                resolve(result);
                return;
              }
            }
            resolve(smallest);
          } catch {
            resolve(null);
          } finally {
            URL.revokeObjectURL(url);
          }
        })();
      } catch {
        URL.revokeObjectURL(url);
        resolve(null);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });

/** The file name a processed upload carries (same stem, new extension). */
export const processedNameFor = (name: string, mime: string): string => {
  const ext =
    mime === "image/webp" ? ".webp" : mime === "image/jpeg" ? ".jpg" : ".png";
  const base = name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : name;
  return `${base}${ext}`;
};

/** Source formats the library Optimize action will re-encode. GIF
 *  (animation would flatten to one frame) and SVG (a vector — there
 *  is nothing to compress) are deliberately left alone. */
const OPTIMIZABLE_MIMES = ["image/jpeg", "image/png", "image/webp"];

/** The optimizer's default target for an existing library image:
 *  WebP — the panel's own default (convert + compress). */
const LIBRARY_TARGET_MIME = "image/webp";

export type OptimizeOutcome = "optimized" | "optimal" | "failed" | "skipped";

export interface OptimizeResult {
  outcome: OptimizeOutcome;
  /** The record as the server stored it after the run (present for
   *  'optimized' and 'optimal'), so callers can show the persisted
   *  state without refetching. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  record?: any;
  /** Bytes saved by an 'optimized' run (original − stored), for the
   *  summary a bulk run reports. */
  savedBytes?: number;
}

/**
 * Runs the optimizer on ONE existing library record, end to end:
 * fetch the stored file, process it, and — when the result is
 * smaller — upload it and swap it in behind the same record
 * (replaceFile: same id/code, old asset destroyed, the backend marks
 * the record optimized from the verified size drop). When the
 * processed file is not smaller, the original stays and the record
 * is marked already-optimal instead. Nothing is faked: a fetch or
 * processing failure reports 'failed' and changes nothing.
 */
export async function optimizeExistingMedia(record: {
  _id?: string;
  id?: string;
  url?: string;
  mimeType?: string;
  originalName?: string;
  filename?: string;
}): Promise<OptimizeResult> {
  const id = String(record._id || record.id || "");
  if (!id || !record.url || !OPTIMIZABLE_MIMES.includes(record.mimeType || "")) {
    return { outcome: "skipped" };
  }
  try {
    const res = await fetch(record.url);
    if (!res.ok) return { outcome: "failed" };
    const blob = await res.blob();
    const mime = blob.type || record.mimeType || "image/png";
    if (!OPTIMIZABLE_MIMES.includes(mime)) return { outcome: "skipped" };
    const name =
      record.originalName ||
      record.filename ||
      `image.${mime === "image/jpeg" ? "jpg" : mime === "image/webp" ? "webp" : "png"}`;
    const file = new File([blob], name, { type: mime });
    const processed = await canvasProcessImage(file, LIBRARY_TARGET_MIME);
    if (!processed) return { outcome: "failed" };
    if (processed.blob.size >= file.size) {
      const updated = await mediaService.markOptimal(
        id,
        {
          format: LIBRARY_TARGET_MIME.split("/")[1] || "webp",
          size: processed.blob.size,
          width: processed.width,
          height: processed.height,
        },
        processed.quality,
      );
      return { outcome: "optimal", record: updated };
    }
    const optimizedFile = new File(
      [processed.blob],
      processedNameFor(name, LIBRARY_TARGET_MIME),
      { type: LIBRARY_TARGET_MIME },
    );
    const uploaded = await mediaService.uploadAsset(
      optimizedFile,
      purposeFromAssetUrl(record.url),
    );
    const updated = await mediaService.replaceFile(id, {
      url: uploaded.secure_url,
      publicId: uploaded.public_id,
      cloudName: uploaded.cloudName,
      entry: uploaded.entry,
      size: uploaded.bytes,
      mimeType: LIBRARY_TARGET_MIME,
      format: uploaded.format,
      dimensions:
        uploaded.width && uploaded.height
          ? { width: uploaded.width, height: uploaded.height }
          : undefined,
      filename: String(uploaded.public_id || "").split("/").pop() || undefined,
      optimizationQuality: processed.quality,
    });
    return {
      outcome: "optimized",
      record: updated,
      savedBytes: Math.max(0, file.size - (uploaded.bytes || processed.blob.size)),
    };
  } catch {
    return { outcome: "failed" };
  }
}

/* ------------------------------------------------------------------ */
/* Image Optimization Studio engine: analysis + settings-driven       */
/* processing. The panel/library pipeline above is the Auto preset    */
/* of this same engine (WebP, ladder quality, 2560px cap).            */
/* ------------------------------------------------------------------ */

export type OutputFormat = "webp" | "avif" | "jpeg" | "png" | "original";
export type QualityMode = "auto" | "high" | "balanced" | "maximum" | "custom";
export type DimensionMode = "original" | "max-edge" | "custom";

export interface OptimizeSettings {
  format: OutputFormat;
  qualityMode: QualityMode;
  /** 1–100, used when qualityMode is 'custom'. */
  customQuality: number;
  dimensionMode: DimensionMode;
  /** Long-edge cap in px when dimensionMode is 'max-edge'. */
  maxLongEdge: number;
  customWidth?: number;
  customHeight?: number;
  lockAspect: boolean;
  /** Keep the alpha channel when the output format supports it.
   *  Off (or JPEG output) flattens transparency onto white. */
  preserveTransparency: boolean;
}

export const DEFAULT_SETTINGS: OptimizeSettings = {
  format: "webp",
  qualityMode: "auto",
  customQuality: 82,
  dimensionMode: "max-edge",
  maxLongEdge: MAX_DIMENSION,
  lockAspect: true,
  preserveTransparency: true,
};

/** Fixed quality each preset encodes at (Auto walks the ladder). */
export const QUALITY_PRESETS: Record<Exclude<QualityMode, "auto" | "custom">, number> = {
  high: 0.9,
  balanced: 0.82,
  maximum: 0.72,
};

export const FORMAT_MIME_MAP: Record<Exclude<OutputFormat, "original">, string> = {
  webp: "image/webp",
  avif: "image/avif",
  jpeg: "image/jpeg",
  png: "image/png",
};

export const targetMimeForSettings = (
  file: File,
  settings: OptimizeSettings,
): string =>
  settings.format === "original"
    ? file.type
    : FORMAT_MIME_MAP[settings.format];

/** Formats whose encode keeps an alpha channel. */
export const ALPHA_FORMATS = ["image/webp", "image/avif", "image/png"];

let avifSupportCache: Promise<boolean> | null = null;
/**
 * Whether THIS browser can encode AVIF through canvas. Chrome can;
 * others may silently fall back to PNG — the blob type tells the
 * truth, so we test once and the UI disables AVIF honestly when the
 * encoder is missing (no multi-megabyte WASM encoder shipped for a
 * format the storefront does not require).
 */
export const avifEncodeSupported = (): Promise<boolean> => {
  if (!avifSupportCache) {
    avifSupportCache = new Promise((resolve) => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 2;
        canvas.height = 2;
        canvas.toBlob(
          (blob) => resolve(blob?.type === "image/avif"),
          "image/avif",
          0.8,
        );
      } catch {
        resolve(false);
      }
    });
  }
  return avifSupportCache;
};

export interface ImageAnalysis {
  name: string;
  mimeType: string;
  extension: string;
  sizeBytes: number;
  width: number;
  height: number;
  /** Reduced "4:3" form. */
  aspectRatio: string;
  orientation: "landscape" | "portrait" | "square";
  /** null when it cannot be determined (e.g. undecodable). */
  hasTransparency: boolean | null;
  animated: boolean;
  /** Only where reliably detectable — never invented. */
  category: "photo" | "transparent graphic" | "graphic" | "animated" | "vector" | "image";
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** Animation detection from the file's own header bytes. */
const detectAnimated = async (file: File): Promise<boolean> => {
  try {
    const head = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
    const text = new TextDecoder("latin1").decode(head);
    if (file.type === "image/gif") {
      // More than one image descriptor (0x2C) after the header.
      let count = 0;
      for (let i = 13; i < head.length; i += 1) {
        if (head[i] === 0x2c) count += 1;
        if (count > 1) return true;
      }
      return text.includes("NETSCAPE2.0");
    }
    if (file.type === "image/webp") return text.includes("ANIM");
    if (file.type === "image/png") return text.includes("acTL");
    return false;
  } catch {
    return false;
  }
};

/**
 * Analyzes an image WITHOUT modifying it: real dimensions from the
 * decoder, transparency from an actual alpha scan of a downscaled
 * copy, animation from header bytes. Nothing is estimated.
 */
export const analyzeImage = async (
  file: File,
): Promise<ImageAnalysis | null> => {
  const animated = await detectAnimated(file);
  const extension = (file.name.split(".").pop() || "").toLowerCase();
  const base = {
    name: file.name,
    mimeType: file.type || "unknown",
    extension,
    sizeBytes: file.size,
    animated,
  };
  if (file.type === "image/svg+xml") {
    return {
      ...base,
      width: 0,
      height: 0,
      aspectRatio: "—",
      orientation: "square",
      hasTransparency: true,
      category: "vector",
    };
  }
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    let hasTransparency: boolean | null = null;
    if (ALPHA_FORMATS.includes(file.type) || file.type === "image/gif") {
      const scale = Math.min(1, 256 / Math.max(width, height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (ctx) {
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        hasTransparency = false;
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] < 255) {
            hasTransparency = true;
            break;
          }
        }
      }
    } else {
      hasTransparency = false;
    }
    bitmap.close();
    const divisor = gcd(width, height) || 1;
    return {
      ...base,
      width,
      height,
      aspectRatio: `${width / divisor}:${height / divisor}`,
      orientation:
        width > height ? "landscape" : height > width ? "portrait" : "square",
      hasTransparency,
      category: animated
        ? "animated"
        : hasTransparency
          ? "transparent graphic"
          : file.type === "image/jpeg" || file.type === "image/avif"
            ? "photo"
            : file.type === "image/png" || file.type === "image/webp"
              ? "graphic"
              : "image",
    };
  } catch {
    return null;
  }
};

/** Output dimensions for the settings — never upscales. */
export const outputDimensions = (
  width: number,
  height: number,
  settings: OptimizeSettings,
): { width: number; height: number } => {
  if (settings.dimensionMode === "original") return { width, height };
  if (settings.dimensionMode === "max-edge") {
    const scale = Math.min(1, settings.maxLongEdge / Math.max(width, height));
    return {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
    };
  }
  const targetW = settings.customWidth || width;
  const targetH = settings.customHeight || height;
  if (settings.lockAspect) {
    const scale = Math.min(1, targetW / width, targetH / height);
    return {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
    };
  }
  return {
    width: Math.max(1, Math.min(width, targetW)),
    height: Math.max(1, Math.min(height, targetH)),
  };
};

export interface StudioProcessResult extends ProcessedImage {
  targetMime: string;
  /** Quality that produced the blob (undefined for PNG). */
  qualityUsed?: number;
  /** True when the result is smaller and may be saved. */
  smaller: boolean;
}

/**
 * Main-thread processing (the worker path below mirrors this).
 * Fixed quality presets encode once at that quality — the result may
 * be larger, and the caller then rejects it with the attempt shown.
 * Auto walks the ladder for the highest quality that shrinks.
 */
const processOnMainThread = async (
  file: File,
  settings: OptimizeSettings,
): Promise<StudioProcessResult | null> => {
  const targetMime = targetMimeForSettings(file, settings);
  try {
    const bitmap = await createImageBitmap(file);
    const out = outputDimensions(bitmap.width, bitmap.height, settings);
    const canvas = document.createElement("canvas");
    canvas.width = out.width;
    canvas.height = out.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close();
      return null;
    }
    const flatten =
      targetMime === "image/jpeg" ||
      !settings.preserveTransparency ||
      !ALPHA_FORMATS.includes(targetMime);
    if (flatten) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const sourceWidth = bitmap.width;
    const sourceHeight = bitmap.height;
    bitmap.close();

    const encode = (quality?: number): Promise<Blob | null> =>
      new Promise((done) => canvas.toBlob(done, targetMime, quality));
    const base = {
      sourceWidth,
      sourceHeight,
      width: out.width,
      height: out.height,
      targetMime,
    };

    if (targetMime === "image/png") {
      const blob = await encode();
      return blob
        ? { blob, ...base, smaller: blob.size < file.size }
        : null;
    }
    if (settings.qualityMode !== "auto") {
      const quality =
        settings.qualityMode === "custom"
          ? Math.min(100, Math.max(1, settings.customQuality)) / 100
          : QUALITY_PRESETS[settings.qualityMode];
      const blob = await encode(quality);
      return blob
        ? {
            blob,
            ...base,
            quality,
            qualityUsed: quality,
            smaller: blob.size < file.size,
          }
        : null;
    }
    let smallest: StudioProcessResult | null = null;
    for (const quality of QUALITY_LADDER) {
      const blob = await encode(quality);
      if (!blob) continue;
      const result: StudioProcessResult = {
        blob,
        ...base,
        quality,
        qualityUsed: quality,
        smaller: blob.size < file.size,
      };
      if (!smallest || blob.size < smallest.blob.size) smallest = result;
      if (result.smaller) return result;
    }
    return smallest;
  } catch {
    return null;
  }
};

/* Web Worker path: decoding + encoding a 8000px image on the main
 * thread freezes the admin; the worker (OffscreenCanvas) keeps the
 * UI alive. Any worker failure falls back to the main thread. */
let optimizerWorker: Worker | null = null;
let workerBroken = false;
let workerSeq = 0;
const workerPending = new Map<
  number,
  { resolve: (r: StudioProcessResult | null) => void; file: File; settings: OptimizeSettings }
>();

const getOptimizerWorker = (): Worker | null => {
  if (workerBroken || typeof Worker === "undefined") return null;
  if (!optimizerWorker) {
    try {
      optimizerWorker = new Worker(
        new URL("./optimizer.worker.ts", import.meta.url),
        { type: "module" },
      );
      optimizerWorker.onmessage = (event: MessageEvent) => {
        const { id, result } = event.data || {};
        const pending = workerPending.get(id);
        if (!pending) return;
        workerPending.delete(id);
        pending.resolve(result ?? null);
      };
      optimizerWorker.onerror = () => {
        workerBroken = true;
        const pending = [...workerPending.values()];
        workerPending.clear();
        pending.forEach((p) =>
          processOnMainThread(p.file, p.settings).then(p.resolve),
        );
      };
    } catch {
      workerBroken = true;
      return null;
    }
  }
  return optimizerWorker;
};

/**
 * Processes one image with the Studio settings. Never throws;
 * null means processing failed (the caller shows a retry).
 */
export const processImageWithSettings = async (
  file: File,
  settings: OptimizeSettings,
): Promise<StudioProcessResult | null> => {
  const worker = getOptimizerWorker();
  if (!worker) return processOnMainThread(file, settings);
  const id = (workerSeq += 1);
  return new Promise((resolve) => {
    workerPending.set(id, { resolve, file, settings });
    worker.postMessage({ id, file, settings });
  });
};
