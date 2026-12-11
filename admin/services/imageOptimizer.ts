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
      const updated = await mediaService.markOptimal(id, {
        format: LIBRARY_TARGET_MIME.split("/")[1] || "webp",
        size: processed.blob.size,
        width: processed.width,
        height: processed.height,
      });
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
