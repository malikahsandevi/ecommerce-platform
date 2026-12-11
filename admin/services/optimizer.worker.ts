// services/optimizer.worker.ts
//
// Web Worker twin of the Studio engine's main-thread pipeline:
// decode with createImageBitmap, draw to an OffscreenCanvas, encode
// with convertToBlob. Keeps multi-megapixel encodes off the admin's
// UI thread. Self-contained by necessity (workers cannot import the
// page bundle's modules the same way) — the ladder and dimension
// rules mirror services/imageOptimizer.ts exactly; keep them in sync.

const QUALITY_LADDER = [0.92, 0.88, 0.84, 0.8, 0.76, 0.72];
const QUALITY_PRESETS: Record<string, number> = {
  high: 0.9,
  balanced: 0.82,
  maximum: 0.72,
};
const FORMAT_MIME_MAP: Record<string, string> = {
  webp: "image/webp",
  avif: "image/avif",
  jpeg: "image/jpeg",
  png: "image/png",
};
const ALPHA_FORMATS = ["image/webp", "image/avif", "image/png"];

interface Settings {
  format: string;
  qualityMode: string;
  customQuality: number;
  dimensionMode: string;
  maxLongEdge: number;
  customWidth?: number;
  customHeight?: number;
  lockAspect: boolean;
  preserveTransparency: boolean;
}

const outputDimensions = (
  width: number,
  height: number,
  settings: Settings,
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

const processImage = async (file: File, settings: Settings) => {
  const targetMime =
    settings.format === "original"
      ? file.type
      : FORMAT_MIME_MAP[settings.format];
  const bitmap = await createImageBitmap(file);
  const out = outputDimensions(bitmap.width, bitmap.height, settings);
  const canvas = new OffscreenCanvas(out.width, out.height);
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
  const base = {
    sourceWidth: bitmap.width,
    sourceHeight: bitmap.height,
    width: out.width,
    height: out.height,
    targetMime,
  };
  bitmap.close();

  const encode = (quality?: number): Promise<Blob | null> =>
    canvas
      .convertToBlob({ type: targetMime, quality })
      .catch(() => null);

  if (targetMime === "image/png") {
    const blob = await encode();
    return blob ? { blob, ...base, smaller: blob.size < file.size } : null;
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
  let smallest: Record<string, unknown> | null = null;
  for (const quality of QUALITY_LADDER) {
    const blob = await encode(quality);
    if (!blob) continue;
    const result = {
      blob,
      ...base,
      quality,
      qualityUsed: quality,
      smaller: blob.size < file.size,
    };
    if (
      !smallest ||
      blob.size < (smallest.blob as Blob).size
    ) {
      smallest = result as unknown as Record<string, unknown>;
    }
    if (result.smaller) return result;
  }
  return smallest;
};

self.onmessage = async (event: MessageEvent) => {
  const { id, file, settings } = event.data || {};
  try {
    const result = await processImage(file, settings);
    (self as unknown as Worker).postMessage({ id, result });
  } catch {
    (self as unknown as Worker).postMessage({ id, result: null });
  }
};
