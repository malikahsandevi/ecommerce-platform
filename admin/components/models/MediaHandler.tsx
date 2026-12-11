import React, { useState, useEffect, useRef } from "react";
import {
  Upload,
  X,
  Info,
  Music,
  FileText,
  Box,
  AlertCircle,
  Image as ImageIcon,
  Trash2,
  Check,
  CheckCircle2,
  ArrowRight,
  Lock,
  Zap,
  Loader2,
  Package,
  Award,
  FolderTree,
} from "lucide-react";
import Button from "@/components/ui/Button";
import Select from "@/components/ui/Select";
import { useBackdropClose } from "@/hooks/useBackdropClose";
import { useScrollLock } from "@/hooks/useScrollLock";
import { mediaService, purposeFromAssetUrl } from "@/services/resourceRegistry";
import {
  canvasProcessImage,
  processedNameFor,
  type ProcessedImage,
} from "@/services/imageOptimizer";
import { useLanguage } from "@/services/i18n";

/** One product in the Edit Media panel's "Used In" list. */
export interface MediaUsageProduct {
  _id: string;
  code?: string | null;
  name: string;
  image?: string;
  status?: string;
}

/** One brand or category in the Edit Media panel's "Used In" list. */
export interface MediaUsageEntity {
  _id: string;
  code?: string | null;
  name: string;
  image?: string;
  /** "active" | "inactive" (derived from isActive by the API). */
  status?: string;
}

/** Everything using the media item being edited ("Used In" panel). */
export interface MediaUsage {
  products: MediaUsageProduct[];
  brands: MediaUsageEntity[];
  categories: MediaUsageEntity[];
}

export type MediaUsageType = "product" | "brand" | "category";

const EMPTY_USAGE: MediaUsage = { products: [], brands: [], categories: [] };

/**
 * Per-file image optimization settings (images only): just the target
 * format. Optimization itself runs ONLY when the user presses the
 * Optimize button (owner's order, 2026-12-11 — no auto-run), and the
 * processed file is kept only when smaller.
 */
export interface ImageOptimization {
  format: "webp" | "jpeg" | "png" | "original";
}

/** Media name + alt text never show an extension (Ahsan
 *  2026-12-12) — strip a trailing image extension for display
 *  and for what gets saved. */
export const stripMediaExtension = (name?: string | null): string =>
  String(name || "").replace(/\.(jpe?g|png|webp|avif|gif|svg)$/i, "");

export interface MediaItem {
  id?: number | string;
  _id?: string;
  /** The raw picked file — present only for not-yet-uploaded items. */
  file?: File;
  title: string;
  altText: string;
  caption: string;
  description: string;
  dimensions: string;
  size: string;
  type: string;
  ext: string;
  date: string;
  previewUrl: string;
  mediaCategory: "image" | "video" | "audio" | "model3d" | "document";
  /** Library status from the Media schema: published | draft | archived. */
  status: string;
  /** Circular-tick selection state in the upload queue (add mode). */
  ticked?: boolean;
  /** This file's image optimization settings (add mode, images only). */
  opt?: ImageOptimization;
  /**
   * Effective upload facts once client-side processing produced the file
   * that will actually be uploaded. Set only when processing changes the
   * upload (different format, or a smaller same-format re-encode).
   */
  effSize?: number;
  effType?: string;
  effName?: string;
  /** Processed output dimensions + the source dimensions they came
   *  from — the from→to story the panel and detail show. */
  effWidth?: number;
  effHeight?: number;
  srcWidth?: number;
  srcHeight?: number;
  /** Attempted conversion size when the processed file was NOT
   *  smaller and the original was kept — shown so the user sees the
   *  conversion that was tried and why the format did not change. */
  attSize?: number;
  attWidth?: number;
  attHeight?: number;
  /** Object URL of the processed blob — what thumbnails/previews show
   *  once processing produced the file that will actually be used, so
   *  the user SEES the processed image, not the original. */
  effUrl?: string;
  /** `${id}|${targetMime}` the eff* fields belong to — guards stale results. */
  procKey?: string;
  /** Processing was attempted for the current settings and failed. */
  procFailed?: boolean;
  /**
   * The record's PERSISTED optimization state (edit mode, read from
   * the Media record): the verified outcome of an earlier optimizer
   * run. Absent/null when the optimizer never touched this record —
   * the panel then shows no saved state, never a guessed one.
   */
  savedOptimization?: {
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
  } | null;
  /**
   * Save-time optimizer outcome claim (add mode): set on the payload
   * handed to onSave so registration can store the state — the
   * backend verifies it against the uploaded file's real size. The
   * original's format/dimensions travel with it so the record can
   * tell the whole from→to story.
   */
  optimization?: {
    outcome: "optimized" | "optimal";
    originalSize?: number;
    originalFormat?: string;
    originalWidth?: number;
    originalHeight?: number;
    /** For 'optimal': the conversion that was attempted and rejected
     *  because it was not smaller — stored so the detail can show it. */
    attemptedFormat?: string;
    attemptedSize?: number;
    attemptedWidth?: number;
    attemptedHeight?: number;
    quality?: number;
  };
}

interface MediaHandlerModalProps {
  isOpen: boolean;
  mode: "add" | "edit";
  initialData?: any | null;
  onClose: () => void;
  onSave: (mediaData: any) => void;
  onDelete?: (mediaId: any) => void;
  /** Edit mode "Used In": open this product's edit form. */
  onOpenProduct?: (productId: string) => void;
  /** Edit mode "Used In": open the edit form of any usage entry. */
  onOpenUsage?: (type: MediaUsageType, id: string) => void;
}

const DEFAULT_OPT: ImageOptimization = {
  format: "webp",
};

const FORMAT_OPTIONS: { value: ImageOptimization["format"]; label: string }[] = [
  { value: "webp", label: "WebP" },
  { value: "jpeg", label: "JPG" },
  { value: "png", label: "PNG" },
  { value: "original", label: "Keep original format" },
];

const FORMAT_MIME: Record<string, string> = {
  webp: "image/webp",
  jpeg: "image/jpeg",
  png: "image/png",
};

const MIME_LABEL: Record<string, string> = {
  "image/webp": "WebP",
  "image/jpeg": "JPG",
  "image/png": "PNG",
};

/** Source formats a canvas re-encode can reproduce at maximum quality. */
const REENCODABLE = ["image/png", "image/jpeg", "image/webp"];

const SCROLLBAR_CLASSES =
  "[&::-webkit-scrollbar]:w-[6px] [&::-webkit-scrollbar]:h-[6px] [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-[var(--primary)] [&::-webkit-scrollbar-thumb]:rounded-[4px] [scrollbar-width:thin] [scrollbar-color:var(--primary)_transparent]";

const formatBytes = (bytes?: number): string => {
  if (bytes === undefined || bytes === null) return "—";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1,
  );
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
};

/**
 * The MIME type this item would be processed into, or null when the
 * optimizer leaves the file untouched (switched off, or a source
 * format canvas cannot re-encode — GIF/SVG).
 */
const targetMimeFor = (item: MediaItem): string | null => {
  if (item.mediaCategory !== "image" || !item.file) return null;
  if (!REENCODABLE.includes(item.file.type)) return null;
  const opt = item.opt ?? DEFAULT_OPT;
  if (opt.format === "original") return item.file.type;
  return FORMAT_MIME[opt.format] || null;
};

// The optimizer's engine (canvasProcessImage, processedNameFor and
// the locked quality/dimension constants) lives in
// services/imageOptimizer.ts, shared with the Media library's
// Optimize actions — one pipeline everywhere.

/** Circular tick — filled orange with a white check, or a hollow ring. */
const TickCircle: React.FC<{ on: boolean; onSurface?: boolean }> = ({
  on,
  onSurface,
}) => (
  <span
    className={`flex h-5 w-5 items-center justify-center rounded-full border-2 transition-all ${
      on
        ? "border-[var(--primary)] bg-[var(--primary)] text-white"
        : onSurface
          ? "border-[var(--text-muted)] bg-transparent text-transparent"
          : "border-gray-400 bg-white/90 text-transparent"
    }`}
  >
    <Check size={12} strokeWidth={4} />
  </span>
);

const MediaHandlerModal: React.FC<MediaHandlerModalProps> = ({
  isOpen,
  mode,
  initialData,
  onClose,
  onSave,
  onDelete,
  onOpenProduct,
  onOpenUsage,
}) => {
  const { t } = useLanguage();
  const [mediaList, setMediaList] = useState<MediaItem[]>([]);
  const [selectedIndex, setSelectedIndex] = useState<number>(0);
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [isPreparing, setIsPreparing] = useState(false);
  /** The Optimize button's run: files finished / total while it works. */
  const [optRun, setOptRun] = useState<{ done: number; total: number } | null>(
    null,
  );
  /** Edit mode: everything using this media item ("Used In" panel). */
  const [usage, setUsage] = useState<MediaUsage>(EMPTY_USAGE);
  const [usageLoading, setUsageLoading] = useState(false);
  /** Edit mode: the saved image file could not be fetched for the optimizer. */
  const [editFileFailed, setEditFileFailed] = useState(false);

  /** Processed results by `${itemId}|${targetMime}`; null = processing failed. */
  const processedBlobsRef = useRef<Map<string, ProcessedImage | null>>(new Map());
  const processingKeysRef = useRef<Set<string>>(new Set());

  // Backdrop dismissal (Ahsan's rule: every popup closes on an outside
  // click) — same press-starts-and-ends-on-the-overlay pattern as the
  // other modals; closing is a cancel, identical to the X button.
  const backdrop = useBackdropClose(onClose, isOpen);

  // Scroll lock (shared popup rule): the page behind never scrolls
  // while the media panel is open.
  useScrollLock(isOpen);

  useEffect(() => {
    if (isOpen) {
      if (mode === "edit" && initialData) {
        setMediaList([
          {
            id: initialData._id || initialData.id || Date.now(),
            title: stripMediaExtension(initialData.title || initialData.name || ""),
            altText: stripMediaExtension(initialData.altText || ""),
            caption: initialData.caption || "",
            description: initialData.description || "",
            dimensions: initialData.dimensions || "N/A",
            size: initialData.size || "0 MB",
            type: initialData.type || "application/octet-stream",
            ext: initialData.ext || "",
            date: initialData.date || new Date().toISOString().split("T")[0],
            previewUrl: initialData.previewUrl || initialData.url || "",
            mediaCategory: initialData.mediaCategory || "image",
            status: initialData.status || "published",
            opt: { ...DEFAULT_OPT },
            savedOptimization: initialData.optimization ?? null,
          },
        ]);
        setSelectedIndex(0);
      } else {
        setMediaList([]);
        setSelectedIndex(0);
      }
      setErrorMessage("");
      setIsPreparing(false);
      setEditFileFailed(false);
      setUsage(EMPTY_USAGE);
    }
  }, [isOpen, mode, initialData]);

  // Edit mode: load everything using this media item for "Used In".
  useEffect(() => {
    if (!isOpen || mode !== "edit") return;
    const mediaId = initialData?._id || initialData?.id;
    if (!mediaId) {
      setUsage(EMPTY_USAGE);
      return;
    }
    let cancelled = false;
    setUsageLoading(true);
    mediaService
      .usage(String(mediaId))
      .then((result) => {
        if (!cancelled) setUsage(result);
      })
      .catch(() => {
        if (!cancelled) setUsage(EMPTY_USAGE);
      })
      .finally(() => {
        if (!cancelled) setUsageLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, mode, initialData]);

  // Edit mode: the optimizer works on the SAVED image, so fetch it into
  // a File once — from then on the item flows through the exact same
  // client-side processing pipeline as a freshly picked file in add
  // mode (background processing effect below, before/after sizes, and
  // the never-grow rule all apply unchanged).
  useEffect(() => {
    if (!isOpen || mode !== "edit") return;
    const item = mediaList[0];
    if (!item || item.mediaCategory !== "image" || item.file) return;
    if (!item.previewUrl) {
      setEditFileFailed(true);
      return;
    }
    let cancelled = false;
    const sourceUrl = item.previewUrl;
    fetch(sourceUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => {
        if (cancelled) return;
        const urlName = sourceUrl.split("/").pop()?.split("?")[0] || "";
        const mime = blob.type || item.type || "image/png";
        const fallbackName = `image.${
          mime === "image/jpeg"
            ? "jpg"
            : mime === "image/webp"
              ? "webp"
              : mime === "image/gif"
                ? "gif"
                : "png"
        }`;
        const file = new File([blob], urlName.includes(".") ? urlName : fallbackName, {
          type: mime,
        });
        setMediaList((prev) =>
          prev.map((it) => (it.id === item.id ? { ...it, file } : it)),
        );
      })
      .catch(() => {
        if (!cancelled) setEditFileFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, mode, mediaList]);

  const currentItem = mediaList[selectedIndex];
  const tickedCount = mediaList.filter((item) => item.ticked).length;
  const allTicked = mediaList.length > 0 && tickedCount === mediaList.length;

  /**
   * The upload this item will actually produce: the processed file
   * when the Optimize button ran for the current settings and produced
   * a smaller file, otherwise null — the original goes up unchanged.
   * Nothing is processed automatically.
   */
  const effectiveOf = (item: MediaItem): { type: string; size?: number } | null => {
    if (item.mediaCategory !== "image" || !item.file || item.procFailed) {
      return null;
    }
    const mime = targetMimeFor(item);
    if (!mime) return null;
    if (item.procKey !== `${item.id}|${mime}`) return null;
    return item.effType ? { type: item.effType, size: item.effSize } : null;
  };

  const willOptimize = (item: MediaItem): boolean => effectiveOf(item) !== null;

  const getProcessedBlob = async (
    item: MediaItem,
    mime: string,
  ): Promise<ProcessedImage | null> => {
    const key = `${item.id}|${mime}`;
    if (processedBlobsRef.current.has(key)) {
      return processedBlobsRef.current.get(key) ?? null;
    }
    const result = item.file ? await canvasProcessImage(item.file, mime) : null;
    processedBlobsRef.current.set(key, result);
    return result;
  };

  /**
   * Stores a finished processing run on its item. Guarded: if the
   * item's settings moved on while processing, the newer key's run
   * owns the item and this stale result is dropped. The never-grow
   * rule lives here: a processed file that is not smaller than the
   * original is discarded and the original is kept (eff* stay empty,
   * which the panels read as "Already optimal — original kept").
   */
  const applyProcessedResult = (
    item: MediaItem,
    key: string,
    result: ProcessedImage | null,
  ) => {
    const file = item.file;
    if (!file) return;
    const mime = key.slice(key.lastIndexOf("|") + 1);
    setMediaList((prev) =>
      prev.map((it) => {
        if (it.id !== item.id) return it;
        if (`${it.id}|${targetMimeFor(it)}` !== key) return it;
        if (!result) {
          if (it.effUrl) URL.revokeObjectURL(it.effUrl);
          return {
            ...it,
            procKey: key,
            procFailed: true,
            effSize: undefined,
            effType: undefined,
            effName: undefined,
            effWidth: undefined,
            effHeight: undefined,
            attSize: undefined,
            attWidth: undefined,
            attHeight: undefined,
            srcWidth: undefined,
            srcHeight: undefined,
            effUrl: undefined,
          };
        }
        const blob = result.blob;
        const useProcessed = blob.size < file.size;
        // The displayed image must BECOME the processed result: hand
        // the thumbnails/previews an object URL for the processed blob
        // (revoking the superseded one). Without this the panel's
        // numbers changed but the picture never did, so the optimizer
        // looked like it did nothing.
        let effUrl: string | undefined;
        if (useProcessed) {
          effUrl = URL.createObjectURL(blob);
          if (it.effUrl && it.effUrl !== effUrl) {
            URL.revokeObjectURL(it.effUrl);
          }
        } else if (it.effUrl) {
          URL.revokeObjectURL(it.effUrl);
        }
        return {
          ...it,
          procKey: key,
          procFailed: false,
          effSize: useProcessed ? blob.size : undefined,
          effType: useProcessed ? mime : undefined,
          effName: useProcessed ? processedNameFor(file.name, mime) : undefined,
          effWidth: useProcessed ? result.width : undefined,
          effHeight: useProcessed ? result.height : undefined,
          // Attempted conversion facts when the original was kept —
          // the card shows what was tried and why nothing changed.
          attSize: useProcessed ? undefined : blob.size,
          attWidth: useProcessed ? undefined : result.width,
          attHeight: useProcessed ? undefined : result.height,
          // Source dimensions are known either way — the panel shows
          // what was checked even when the original is kept.
          srcWidth: result.sourceWidth,
          srcHeight: result.sourceHeight,
          effUrl,
        };
      }),
    );
  };


  /** True when processing already ran for the item's CURRENT settings
   *  and the original was kept because the result was not smaller. */
  const keptOriginal = (item: MediaItem): boolean => {
    const mime = targetMimeFor(item);
    if (!mime || item.procFailed || item.effType) return false;
    return item.procKey === `${item.id}|${mime}`;
  };


  /**
   * The Optimize button: runs the pipeline NOW for the given images
   * and waits, so the result card's from→to numbers are final when it
   * finishes. Nothing runs automatically (owner's order) — no press,
   * no optimization, and Save then uploads the originals untouched.
   * A cached failure is retried (its cache entry is dropped first).
   */
  const runOptimization = async (items: MediaItem[]) => {
    const work = items.filter((it) => it.file && targetMimeFor(it));
    if (!work.length || optRun) return;
    setOptRun({ done: 0, total: work.length });
    try {
      let done = 0;
      for (const item of work) {
        const mime = targetMimeFor(item);
        if (!mime) continue;
        const key = `${item.id}|${mime}`;
        if (
          processedBlobsRef.current.has(key) &&
          processedBlobsRef.current.get(key) === null
        ) {
          processedBlobsRef.current.delete(key);
        }
        const result = await getProcessedBlob(item, mime);
        applyProcessedResult(item, key, result);
        done += 1;
        setOptRun({ done, total: work.length });
      }
    } finally {
      setOptRun(null);
    }
  };

  if (!isOpen) return null;

  const ALLOWED_EXTENSIONS = [
    "pdf",
    "doc",
    "docx",
    "xls",
    "xlsx",
    "ppt",
    "pptx",
    "txt",
    "csv",
    "glb",
    "gltf",
  ];

  const validateAndGetCategory = (
    file: File,
  ): MediaItem["mediaCategory"] | null => {
    const fileType = file.type.toLowerCase();
    const extension = file.name.split(".").pop()?.toLowerCase() || "";

    if (fileType.startsWith("image/")) return "image";
    if (fileType.startsWith("video/")) return "video";
    if (fileType.startsWith("audio/")) return "audio";
    if (ALLOWED_EXTENSIONS.includes(extension)) {
      return extension === "glb" || extension === "gltf"
        ? "model3d"
        : "document";
    }
    return null;
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    if (!files.length) return;

    setErrorMessage("");
    const validItems: MediaItem[] = [];
    let hasInvalidFiles = false;

    files.forEach((file, i) => {
      const category = validateAndGetCategory(file);

      if (!category) {
        hasInvalidFiles = true;
        return;
      }

      const previewUrl = URL.createObjectURL(file);
      const newItem: MediaItem = {
        id: `${Date.now()}-${i}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        title: stripMediaExtension(file.name),
        altText: file.name.split(".")[0].replace(/[-_]/g, " "),
        caption: "",
        description: "",
        dimensions:
          category === "image" || category === "video" ? t("Detecting...") : "N/A",
        size: `${(file.size / (1024 * 1024)).toFixed(2)} MB`,
        type: file.type || `application/${file.name.split(".").pop()}`,
        ext: `.${file.name.split(".").pop()}`,
        date: new Date().toISOString().split("T")[0],
        previewUrl: previewUrl,
        mediaCategory: category,
        status: "published",
        ticked: true,
        opt: { ...DEFAULT_OPT },
      };

      if (category === "image") {
        const img = new Image();
        img.src = previewUrl;
        img.onload = () => {
          setMediaList((prev) =>
            prev.map((item) =>
              item.id === newItem.id
                ? {
                    ...item,
                    dimensions: `${img.naturalWidth} x ${img.naturalHeight} px`,
                  }
                : item,
            ),
          );
        };
      }

      validItems.push(newItem);
    });

    if (hasInvalidFiles) {
      setErrorMessage(
        t("Some unsupported files were rejected. Only Images, Videos, Audios and Documents are allowed."),
      );
    }

    if (validItems.length > 0) {
      if (mediaList.length === 0) {
        // Land on the first IMAGE in the batch (not simply the first
        // file) so the optimization panel opens on something it can
        // actually optimize.
        const firstImageIdx = validItems.findIndex(
          (item) => item.mediaCategory === "image",
        );
        setSelectedIndex(firstImageIdx >= 0 ? firstImageIdx : 0);
      }
      setMediaList((prev) => [...prev, ...validItems]);
    }
    // Allow picking the same file again later.
    e.target.value = "";
  };

  const handleInputChange = (field: keyof MediaItem, value: string) => {
    if (selectedIndex === undefined || !mediaList[selectedIndex]) return;
    setMediaList((prev) => {
      const updated = [...prev];
      updated[selectedIndex] = { ...updated[selectedIndex], [field]: value };
      return updated;
    });
  };

  const toggleTick = (index: number) => {
    setMediaList((prev) =>
      prev.map((item, i) =>
        i === index ? { ...item, ticked: !item.ticked } : item,
      ),
    );
  };

  const handleSelectAllToggle = () => {
    const next = !allTicked;
    setMediaList((prev) => prev.map((item) => ({ ...item, ticked: next })));
  };

  /** Drops an item's cached processing state (add mode). */
  const clearProcessingCacheFor = (item: MediaItem) => {
    const prefix = `${item.id}|`;
    processedBlobsRef.current.forEach((_, key) => {
      if (key.startsWith(prefix)) processedBlobsRef.current.delete(key);
    });
    processingKeysRef.current.forEach((key) => {
      if (key.startsWith(prefix)) processingKeysRef.current.delete(key);
    });
  };

  /** Removes one queued file (add mode) and keeps the active index sane. */
  const removeQueueItem = (index: number) => {
    const item = mediaList[index];
    if (item) {
      if (item.previewUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(item.previewUrl);
      }
      if (item.effUrl) {
        URL.revokeObjectURL(item.effUrl);
      }
      clearProcessingCacheFor(item);
    }
    setMediaList((prev) => prev.filter((_, i) => i !== index));
    setSelectedIndex((prev) => {
      if (index < prev) return prev - 1;
      if (index === prev) {
        return Math.max(0, Math.min(prev, mediaList.length - 2));
      }
      return prev;
    });
  };

  /** Clears the whole upload queue (add mode "Remove All"). */
  const handleRemoveAll = () => {
    mediaList.forEach((item) => {
      if (item.previewUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(item.previewUrl);
      }
      if (item.effUrl) {
        URL.revokeObjectURL(item.effUrl);
      }
    });
    processedBlobsRef.current.clear();
    processingKeysRef.current.clear();
    setMediaList([]);
    setSelectedIndex(0);
  };

  /**
   * Writes a settings patch to every queued image. The settings are
   * queue-wide — one switch, one format, for everything being
   * uploaded; the old This/Selected/All scope chips only made a new
   * person guess which images their change touched.
   */
  const applyOpt = (patch: Partial<ImageOptimization>) => {
    setMediaList((prev) =>
      prev.map((item) =>
        item.mediaCategory === "image" && item.file
          ? { ...item, opt: { ...(item.opt ?? DEFAULT_OPT), ...patch } }
          : item,
      ),
    );
  };

  /** Edit mode: optimization settings apply to the single edited image. */
  const applyEditOpt = (patch: Partial<ImageOptimization>) => {
    setMediaList((prev) =>
      prev.map((item, i) =>
        i === selectedIndex
          ? { ...item, opt: { ...(item.opt ?? DEFAULT_OPT), ...patch } }
          : item,
      ),
    );
  };

  /**
   * The processed result IF the Optimize button ran for the item's
   * current settings — Save must never process on its own. Null when
   * the button was never pressed (or the format changed since), which
   * means the original file is what gets saved.
   */
  const ranResult = (item: MediaItem): ProcessedImage | null => {
    const mime = targetMimeFor(item);
    if (!mime || item.procKey !== `${item.id}|${mime}`) return null;
    return processedBlobsRef.current.get(`${item.id}|${mime}`) ?? null;
  };

  const handleSaveClick = async () => {
    if (mode === "edit") {
      if (!currentItem || isPreparing) return;
      setIsPreparing(true);
      setErrorMessage("");
      try {
        let itemToSave: MediaItem = currentItem;
        // When the optimizer produced a SMALLER file, replace the saved
        // file behind this record first: upload the processed file
        // directly to Cloudinary, then swap it in via PUT /media/:id/file
        // (same record, same code — every link keeps working, and the
        // backend rewrites stored URL references + destroys the old
        // asset). Only then does the normal details save proceed.
        let keptByOptimizer = false;
        let attempted: { format: string; size: number; width: number; height: number } | undefined;
        if (currentItem.mediaCategory === "image" && currentItem.file) {
          const mime = targetMimeFor(currentItem);
          // Only a button run counts — Save never optimizes on its own.
          const processed = mime ? ranResult(currentItem) : null;
          if (mime && processed) {
            const blob = processed.blob;
            if (blob.size >= currentItem.file.size) {
              // The pipeline ran and the never-grow rule kept the
              // original — the "already optimal" outcome, recorded
              // on the record below so the library can show it, with
              // the attempted conversion so the detail can show why
              // the format did not change.
              keptByOptimizer = true;
              attempted = {
                format: mime.split("/")[1] || "",
                size: blob.size,
                width: processed.width,
                height: processed.height,
              };
            }
            if (blob && blob.size < currentItem.file.size) {
              const optimizedFile = new File(
                [blob],
                processedNameFor(currentItem.file.name, mime),
                { type: mime },
              );
              // The replacement stays in the same folder family as
              // the record it replaces (storage organization).
              const uploaded = await mediaService.uploadAsset(
                optimizedFile,
                purposeFromAssetUrl(currentItem.previewUrl),
              );
              const updated = await mediaService.replaceFile(
                String(currentItem.id),
                {
                  url: uploaded.secure_url,
                  publicId: uploaded.public_id,
                  cloudName: uploaded.cloudName,
                  entry: uploaded.entry,
                  size: uploaded.bytes,
                  mimeType: mime,
                  format: uploaded.format,
                  dimensions:
                    uploaded.width && uploaded.height
                      ? { width: uploaded.width, height: uploaded.height }
                      : undefined,
                  filename:
                    String(uploaded.public_id || "").split("/").pop() ||
                    undefined,
                  optimizationQuality: processed.quality,
                },
              );
              itemToSave = {
                ...currentItem,
                previewUrl: updated?.url || uploaded.secure_url,
              };
            }
          }
        }
        if (keptByOptimizer && currentItem.savedOptimization?.status !== "optimized") {
          // Record the already-optimal outcome (best effort — the
          // details save below proceeds either way). A failed
          // processing run never reaches here: it records nothing.
          try {
            await mediaService.markOptimal(String(currentItem.id), attempted);
          } catch {
            /* the state simply stays unrecorded */
          }
        }
        // The fetched File must not travel upward — the page treats an
        // item WITH a file as a brand-new upload.
        const { file: _fetchedFile, ...details } = itemToSave;
        onSave(details);
      } catch (error) {
        setErrorMessage(
          error instanceof Error
            ? error.message
            : t("The optimized image could not be saved. Nothing was changed — please try again."),
        );
      } finally {
        setIsPreparing(false);
      }
      return;
    }
    if (!mediaList.length || isPreparing) return;
    setIsPreparing(true);
    try {
      // Every queued item uploads: images whose settings optimize them
      // send their processed file, everything else sends the original.
      const payloads: MediaItem[] = [];
      for (const item of mediaList) {
        let file = item.file;
        // The optimizer outcome this upload carries, so the new
        // record is born with its verified state (the backend checks
        // the claim against the uploaded file's real size): a
        // smaller processed file → 'optimized' with the original's
        // size; a processed-but-not-smaller run → 'optimal'; a
        // failed run → no claim at all.
        let optimization: MediaItem["optimization"];
        if (file && item.mediaCategory === "image") {
          const mime = targetMimeFor(item);
          // Only a button run counts — Save never optimizes on its own.
          const processed = mime ? ranResult(item) : null;
          if (mime && processed) {
            const blob = processed.blob;
            if (blob.size < file.size) {
              optimization = {
                outcome: "optimized",
                originalSize: file.size,
                originalFormat: file.type.split("/")[1] || undefined,
                originalWidth: processed.sourceWidth,
                originalHeight: processed.sourceHeight,
                quality: processed.quality,
              };
              file = new File([blob], processedNameFor(file.name, mime), {
                type: mime,
              });
            } else {
              optimization = {
                outcome: "optimal",
                attemptedFormat: mime.split("/")[1] || undefined,
                attemptedSize: blob.size,
                attemptedWidth: processed.width,
                attemptedHeight: processed.height,
                quality: processed.quality,
              };
            }
          }
        }
        payloads.push({ ...item, file, optimization });
      }
      onSave(payloads);
    } finally {
      setIsPreparing(false);
    }
  };

  const handleDeleteClick = () => {
    if (!currentItem) return;
    if (onDelete) {
      onDelete(currentItem.id || currentItem._id);
    }
    const updatedList = mediaList.filter((_, idx) => idx !== selectedIndex);
    setMediaList(updatedList);
    setSelectedIndex(Math.max(0, selectedIndex - 1));
  };

  const renderThumbnail = (item: MediaItem) => {
    switch (item.mediaCategory) {
      case "image":
        return (
          <img
            src={item.effUrl || item.previewUrl}
            alt={item.altText || item.title || ""}
            loading="lazy"
            decoding="async"
            className="w-full h-full object-cover"
          />
        );
      case "video":
        return (
          <video src={item.previewUrl} preload="none" className="w-full h-full object-cover" />
        );
      case "audio":
        return <Music className="w-8 h-8 text-[var(--primary)]" />;
      case "model3d":
        return <Box className="w-8 h-8 text-[var(--text-soft)]" />;
      default:
        return <FileText className="w-8 h-8 text-[var(--text-muted)]" />;
    }
  };

  const renderDropZone = (className: string) => (
    <label
      className={`border-2 border-dashed rounded-xl p-3 flex flex-col items-center justify-center cursor-pointer transition-all border-[var(--border)] bg-[var(--background)] hover:border-[var(--primary)] ${className}`}
    >
      <Upload className="w-8 h-8 sm:w-10 sm:h-10 mb-2 text-[var(--primary)]" />
      <p className="text-xs sm:text-sm font-medium text-center text-[var(--text)]">
        {t("DRAG & DROP MEDIA FILES HERE")}
      </p>
      <p className="text-[11px] sm:text-xs mt-1 text-center text-[var(--text-muted)]">
        {t("Accepted: Images, Videos, Audio & Documents")}
      </p>
      <input
        type="file"
        multiple
        accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.glb,.gltf"
        className="hidden"
        onChange={handleFileUpload}
      />
    </label>
  );

  const renderDetailsColumn = (widthClass: string) => (
    <div
      className={`w-full ${widthClass} p-3 flex flex-col gap-3 overflow-y-auto bg-[var(--background)] ${SCROLLBAR_CLASSES} border rounded-xl border-[var(--border)]`}
    >
      {currentItem ? (
        <>
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider mb-4 text-[var(--text-muted)]">
              {t("MEDIA DETAILS")}
            </h3>
            <div className="space-y-3 sm:space-y-4">
              <div>
                <label className="block text-xs mb-1 text-[var(--text-soft)]">
                  {t("Title / Name")}
                </label>
                <input
                  type="text"
                  value={currentItem.title}
                  onChange={(e) =>
                    handleInputChange("title", e.target.value)
                  }
                  className="w-full rounded-md px-3 py-1.5 text-xs focus:outline-none bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] focus:border-[var(--primary)]"
                />
              </div>

              <div>
                <label className="flex items-center gap-1 text-xs mb-1 text-[var(--text-soft)]">
                  {t("Alt Text (SEO)")}{" "}
                  <Info size={12} className="text-[var(--text-muted)]" />
                </label>
                <input
                  type="text"
                  value={currentItem.altText}
                  onChange={(e) =>
                    handleInputChange("altText", e.target.value)
                  }
                  className="w-full rounded-md px-3 py-1.5 text-xs focus:outline-none bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] focus:border-[var(--primary)]"
                />
              </div>

              <div>
                <label className="block text-xs mb-1 text-[var(--text-soft)]">
                  {t("Caption")}
                </label>
                <textarea
                  rows={2}
                  value={currentItem.caption}
                  onChange={(e) =>
                    handleInputChange("caption", e.target.value)
                  }
                  className="w-full rounded-md px-3 py-1.5 text-xs focus:outline-none resize-none bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] focus:border-[var(--primary)]"
                />
              </div>

              <div>
                <label className="block text-xs mb-1 text-[var(--text-soft)]">
                  {t("Description")}
                </label>
                <textarea
                  rows={2}
                  value={currentItem.description}
                  onChange={(e) =>
                    handleInputChange("description", e.target.value)
                  }
                  className="w-full rounded-md px-3 py-1.5 text-xs focus:outline-none resize-none bg-[var(--surface)] border border-[var(--border)] text-[var(--text)] focus:border-[var(--primary)]"
                />
              </div>

              <div>
                <label className="block text-xs mb-1 text-[var(--text-soft)]">
                  {t("Status")}
                </label>
                <Select
                  value={currentItem.status || "published"}
                  options={[
                    { value: "published", label: t("Published") },
                    { value: "draft", label: t("Draft") },
                    { value: "archived", label: t("Archived") },
                  ]}
                  onChange={(val) => handleInputChange("status", val)}
                  variant="outline"
                  size="sm"
                  fullWidth
                  triggerClassName="px-3 py-1.5 rounded-md font-normal"
                />
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-[var(--border)]">
            <h3 className="text-xs font-semibold uppercase tracking-wider mb-3 text-[var(--text-muted)]">
              {t("System Auto-Generated Info (Read-only)")}
            </h3>
            <div className="space-y-2 text-xs text-[var(--text-soft)]">
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">{t("Category")}</span>
                <span className="font-mono capitalize">
                  {currentItem.mediaCategory}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">
                  {t("Dimensions")}
                </span>
                <span className="font-mono">
                  {currentItem.dimensions}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">
                  {t("File Size")}
                </span>
                <span className="font-mono">{currentItem.size}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">
                  {t("Media Type")}
                </span>
                <span className="font-mono">{currentItem.type}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">
                  {t("Upload Date")}
                </span>
                <span className="font-mono">{currentItem.date}</span>
              </div>
            </div>
          </div>
        </>
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center text-center p-6 min-h-[150px]">
          <Info className="w-10 h-10 mb-2 opacity-30 text-[var(--text-muted)]" />
          <p className="text-xs font-medium text-[var(--text-soft)]">
            {t("No details available")}
          </p>
          <p className="text-[11px] mt-1 text-[var(--text-muted)]">
            {t("Upload media files to view and edit details here.")}
          </p>
        </div>
      )}
    </div>
  );

  /* ------------------------- Add-mode pieces ------------------------- */

  const badgeOf = (item: MediaItem) => {
    if (item.mediaCategory !== "image" || !item.file) return null;
    // Every processed state carries its own badge, so a thumbnail
    // always says what will happen to the file: green ⚡ + format +
    // saved % when it will be optimized, a neutral "Optimal" when
    // the original is being kept, red "Failed" when processing
    // failed. No badge = not processed yet.
    if (item.procFailed) {
      return (
        <span className="absolute top-1.5 right-1.5 z-10 flex items-center gap-0.5 rounded-full bg-red-600 px-1.5 py-0.5 text-[9px] font-semibold text-white">
          {t("Failed")}
        </span>
      );
    }
    const eff = effectiveOf(item);
    if (!eff) {
      if (keptOriginal(item)) {
        return (
          <span className="absolute top-1.5 right-1.5 z-10 flex items-center gap-0.5 rounded-full bg-black/60 px-1.5 py-0.5 text-[9px] font-semibold text-white">
            {t("Optimal")}
          </span>
        );
      }
      return null;
    }
    const pct =
      eff.size !== undefined && item.file
        ? Math.round((1 - eff.size / item.file.size) * 100)
        : null;
    return (
      <span className="absolute top-1.5 right-1.5 z-10 flex items-center gap-0.5 rounded-full bg-green-600 px-1.5 py-0.5 text-[9px] font-semibold text-white">
        <Zap size={9} className="fill-current" />
        {MIME_LABEL[eff.type] || t("Optimized")}
        {pct !== null && pct > 0 ? ` −${pct}%` : ""}
      </span>
    );
  };

  const renderUploadedPanel = () => (
    <div className="flex min-h-0 flex-col rounded-xl border border-[var(--border)] bg-[var(--background)] p-3">
      <div className="flex shrink-0 items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
          {t("Uploaded Images")}
        </h3>
        <div className="flex items-center gap-3">
          {mediaList.length > 0 && (
            <button
              type="button"
              onClick={handleSelectAllToggle}
              className="flex items-center gap-1.5 text-xs font-medium text-[var(--primary)]"
            >
              <TickCircle on={allTicked} onSurface />
              {allTicked ? t("Deselect All") : t("Select All")}
            </button>
          )}
          <span className="text-[11px] text-[var(--text-muted)]">
            {t(mediaList.length === 1 ? "{count} file" : "{count} files").replace("{count}", String(mediaList.length))}
            {mediaList.length > 3 ? t(" — scroll →") : ""}
          </span>
        </div>
      </div>

      {mediaList.length > 0 ? (
        <div
          className={`mt-3 flex gap-3 overflow-x-auto overflow-y-hidden pb-2 ${SCROLLBAR_CLASSES}`}
        >
          {mediaList.map((item, index) => (
            <div
              key={item.id}
              onClick={() => setSelectedIndex(index)}
              className={`group relative h-24 w-24 shrink-0 cursor-pointer overflow-hidden rounded-lg border-2 transition-all bg-[var(--background)] ${
                selectedIndex === index
                  ? "border-[var(--primary)]"
                  : "border-[var(--border)]"
              }`}
            >
              <div className="flex h-full w-full items-center justify-center overflow-hidden">
                {renderThumbnail(item)}
              </div>
              <button
                type="button"
                aria-label={item.ticked ? t("Deselect file") : t("Select file")}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleTick(index);
                }}
                className="absolute left-1.5 top-1.5 z-10"
              >
                <TickCircle on={!!item.ticked} />
              </button>
              {badgeOf(item)}
              {/* Hover / active remove bar — parked below the card's
                  bottom edge, it slides up over the filename strip. */}
              <div
                className={`absolute inset-x-0 bottom-0 z-10 transition-transform duration-200 ${
                  selectedIndex === index
                    ? "translate-y-0"
                    : "translate-y-full group-hover:translate-y-0"
                }`}
              >
                <button
                  type="button"
                  aria-label={t("Remove {name}").replace("{name}", item.title)}
                  onClick={(e) => {
                    e.stopPropagation();
                    removeQueueItem(index);
                  }}
                  className="flex w-full items-center justify-center gap-1 bg-red-600/90 py-1 text-[10px] font-semibold text-white transition-colors hover:bg-red-600"
                >
                  <Trash2 size={11} />
                  {t("Remove")}
                </button>
              </div>
              <div className="absolute bottom-0 inset-x-0 bg-black/80 px-1.5 py-0.5 text-center text-[9px] truncate text-[var(--text-soft)]">
                {item.title}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-3 flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border)] text-center">
          <ImageIcon className="mb-2 h-10 w-10 opacity-40 text-[var(--text-muted)]" />
          <p className="text-xs sm:text-sm font-medium text-[var(--text)]">
            {t("No media yet")}
          </p>
          <p className="mt-1 text-[11px] sm:text-xs text-[var(--text-muted)]">
            {t("Upload media to see details and manage attributes.")}
          </p>
        </div>
      )}
    </div>
  );

  /* ------------- Image Optimization panel (add + edit) -------------
   * One switch, one format choice, and a result card that tells the
   * whole story. Processing is automatic — there is no run button to
   * guess at — and every state says plainly what happens to the file:
   * optimized (from → to, with the saving), already optimal (checked,
   * original kept), off, failed, or still working. The old panel's
   * scope chips, overlapping Convert/Compress toggles and manual
   * Convert button are gone: they were the confusion.
   */

  type OptState =
    | "optimized"
    | "optimal"
    | "pending"
    | "failed"
    | "not-run"
    | "unsupported";

  const optStateOf = (item: MediaItem): OptState => {
    if (!item.file) return "unsupported";
    if (!REENCODABLE.includes(item.file.type)) return "unsupported";
    const mime = targetMimeFor(item);
    const ran = mime !== null && item.procKey === `${item.id}|${mime}`;
    if (!ran) return optRun ? "pending" : "not-run";
    if (item.procFailed) return "failed";
    if (effectiveOf(item)?.size !== undefined) return "optimized";
    if (keptOriginal(item)) return "optimal";
    return "not-run";
  };

  /** "PNG · 4.2 MB · 4000 × 3000" — one side of a conversion. */
  const fileFacts = (
    formatLabel: string,
    size?: number,
    width?: number,
    height?: number,
  ): string =>
    [
      formatLabel,
      size !== undefined ? formatBytes(size) : null,
      width && height ? `${width} × ${height}` : null,
    ]
      .filter(Boolean)
      .join(" · ");

  const mimeLabel = (mime?: string): string =>
    MIME_LABEL[mime || ""] ||
    (mime ? (mime.split("/")[1] || "").toUpperCase() : "—");

  const formatWord = (format?: string): string => {
    if (!format) return "—";
    const word = format.toLowerCase();
    return word === "jpg" || word === "jpeg"
      ? "JPG"
      : word === "webp"
        ? "WebP"
        : word.toUpperCase();
  };

  /** Panel header + format choice + locked quality. The Optimize
   *  button below the result card is what runs it — nothing is
   *  automatic. */
  const renderOptControls = (
    panelOpt: ImageOptimization,
    apply: (patch: Partial<ImageOptimization>) => void,
  ) => (
    <>
      <div className="min-w-0 shrink-0">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[var(--primary)]">
          <Zap size={14} className="fill-current" />
          {t("Image Optimization")}
        </h3>
        <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">
          {t("Makes images smaller so pages load faster. The highest quality that shrinks the file is used automatically.")}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-[var(--text-soft)]">
            {t("Convert to:")}
          </span>
          {FORMAT_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => apply({ format: option.value })}
              className={`flex items-center gap-1 rounded-full border px-3 py-1 text-xs transition-all ${
                panelOpt.format === option.value
                  ? "border-[var(--primary)] bg-[var(--primary)] font-semibold text-white"
                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--text-soft)]"
              }`}
            >
              {option.value === "original" ? t(option.label) : option.label}
              {option.value === "webp" && (
                <span
                  className={`text-[9px] font-bold uppercase ${
                    panelOpt.format === "webp" ? "text-white/85" : "text-[var(--primary)]"
                  }`}
                >
                  {t("Best")}
                </span>
              )}
              {panelOpt.format === option.value && (
                <Check size={11} strokeWidth={3.5} />
              )}
            </button>
          ))}
        <span className="ml-auto flex items-center gap-1 text-[10px] font-semibold text-[var(--primary)]">
          <Lock size={10} />
          {t("Quality: AUTO — best result")}
        </span>
      </div>
    </>
  );

  /**
   * THE Optimize button — the one action that runs the pipeline.
   * Full width, unmissable, with real per-file progress while it
   * works. Pressing it again after a format change re-runs.
   */
  const renderOptButton = (label: string, disabled: boolean, onRun: () => void) => (
    <button
      type="button"
      disabled={disabled || Boolean(optRun)}
      onClick={onRun}
      className="flex w-full shrink-0 items-center justify-center gap-2 rounded-lg bg-[var(--primary)] px-4 py-2.5 text-sm font-semibold text-white transition-all hover:bg-[var(--primary-dark)] disabled:cursor-not-allowed disabled:opacity-50"
    >
      {optRun ? (
        <Loader2 size={16} className="animate-spin" />
      ) : (
        <Zap size={16} className="fill-current" />
      )}
      {optRun
        ? optRun.total > 1
          ? `${t("Optimizing…")} ${optRun.done}/${optRun.total}`
          : t("Optimizing…")
        : label}
    </button>
  );

  /**
   * The result card for ONE image — the permanent, plain answer to
   * "did it optimize, and what did it become?". `footer` carries the
   * queue total (add mode) or the on-save note (edit mode).
   */
  const renderOptResultCard = (item: MediaItem, footer?: React.ReactNode) => {
    const state = optStateOf(item);
    const file = item.file;
    const fromFacts = file
      ? fileFacts(mimeLabel(file.type), file.size, item.srcWidth, item.srcHeight)
      : "";
    const savedPct =
      state === "optimized" && file && item.effSize !== undefined
        ? Math.round((1 - item.effSize / file.size) * 100)
        : null;

    const head = (
      tone: "green" | "red" | "neutral" | "pending",
      Icon: React.ElementType,
      text: string,
      spin = false,
    ) => (
      <p
        className={`flex items-center gap-1.5 text-[13px] font-semibold ${
          tone === "green"
            ? "text-emerald-600"
            : tone === "red"
              ? "text-red-500"
              : tone === "pending"
                ? "text-[var(--primary)]"
                : "text-[var(--text)]"
        }`}
      >
        <Icon size={15} className={`shrink-0 ${spin ? "animate-spin" : ""}`} />
        {text}
        {savedPct !== null && savedPct > 0 && (
          <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-600">
            −{savedPct}%
          </span>
        )}
      </p>
    );

    return (
      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-xs">
        <p className="mb-1.5 max-w-full truncate font-medium text-[var(--text)]">
          {item.title}
        </p>
        {state === "optimized" ? (
          <>
            {head("green", CheckCircle2, t("Optimized"))}
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-[var(--text-muted)] line-through">
                {fromFacts}
              </span>
              <ArrowRight size={13} className="shrink-0 text-[var(--text-muted)]" />
              <span className="font-bold text-emerald-600">
                {fileFacts(
                  mimeLabel(item.effType),
                  item.effSize,
                  item.effWidth,
                  item.effHeight,
                )}
              </span>
            </div>
          </>
        ) : state === "optimal" ? (
          <>
            {head("neutral", Check, t("Already optimal"))}
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-medium text-[var(--text-soft)]">{fromFacts}</span>
              <ArrowRight size={13} className="shrink-0 text-[var(--text-muted)]" />
              <span className="text-[var(--text-muted)]">
                {fileFacts(
                  mimeLabel(targetMimeFor(item) || undefined),
                  item.attSize,
                  item.attWidth,
                  item.attHeight,
                )}
              </span>
            </div>
            <p className="mt-1 text-[var(--text-muted)]">
              {t("The converted file was not smaller, so the original is kept — format and size stay as they are.")}
            </p>
          </>
        ) : state === "pending" ? (
          <>
            {head("pending", Loader2, t("Optimizing…"), true)}
            <p className="mt-1 text-[var(--text-muted)]">{fromFacts}</p>
          </>
        ) : state === "failed" ? (
          <>
            {head(
              "red",
              AlertCircle,
              t("Optimization failed — the original file will be used."),
            )}
            <p className="mt-1 text-[var(--text-muted)]">{fromFacts}</p>
          </>
        ) : state === "not-run" ? (
          <>
            {head("neutral", Info, t("Not optimized yet"))}
            <p className="mt-1 text-[var(--text-muted)]">
              {fromFacts}
              {" — "}
              {t("press the Optimize button below to convert it to {format} and make it smaller.").replace(
                "{format}",
                mimeLabel(targetMimeFor(item) || undefined),
              )}
            </p>
          </>
        ) : (
          <>
            {head("neutral", Info, t("Not optimized"))}
            <p className="mt-1 text-[var(--text-muted)]">
              {t("Optimization does not apply to this file type.")} {fromFacts}
            </p>
          </>
        )}
        {footer}
      </div>
    );
  };

  /**
   * Add-mode panel: the switch and format apply to every queued
   * image; the card shows the selected image's own result and the
   * queue's total saving underneath.
   */
  const renderOptimizationPanel = (forcedOverlayText?: string) => {
    const imageItems = mediaList.filter(
      (item) => item.mediaCategory === "image" && item.file,
    );
    const activeIsImage = !!(
      currentItem &&
      currentItem.mediaCategory === "image" &&
      currentItem.file
    );
    const displayItem: MediaItem | null =
      (activeIsImage ? currentItem : imageItems[0]) ?? null;
    const usingFallback = !!displayItem && !activeIsImage;
    const panelOpt: ImageOptimization = displayItem?.opt ?? DEFAULT_OPT;

    const optimizedItems = imageItems.filter(
      (item) => optStateOf(item) === "optimized",
    );
    const pendingCount = imageItems.filter(
      (item) => optStateOf(item) === "pending",
    ).length;
    const totalOriginal = imageItems.reduce(
      (sum, item) => sum + (item.file?.size ?? 0),
      0,
    );
    const totalEffective = imageItems.reduce((sum, item) => {
      const eff = effectiveOf(item);
      return sum + (eff?.size ?? item.file?.size ?? 0);
    }, 0);
    const totalSavedPct =
      totalOriginal > 0 && totalEffective < totalOriginal
        ? Math.round((1 - totalEffective / totalOriginal) * 100)
        : 0;

    const showOptimizerOverlay = forcedOverlayText
      ? true
      : imageItems.length === 0;

    return (
      <div className="relative flex min-h-0 flex-col overflow-hidden rounded-xl border border-[var(--primary)] bg-[var(--primary)]/5">
        <div
          className={`flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 ${SCROLLBAR_CLASSES} ${
            showOptimizerOverlay ? "pointer-events-none" : ""
          }`}
        >
          {renderOptControls(panelOpt, applyOpt)}

          {usingFallback && (
            <p className="text-[11px] text-[var(--text-muted)]">
              {t("Selected file is not an image — showing the first image.")}
            </p>
          )}

          {displayItem ? (
            renderOptResultCard(
              displayItem,
              imageItems.length > 1 &&
              (optimizedItems.length > 0 || optRun) ? (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-[var(--border)] pt-2">
                  <span className="font-semibold text-[var(--text)]">
                    {pendingCount > 0
                      ? t("Optimizing {count} images…").replace(
                          "{count}",
                          String(pendingCount),
                        )
                      : t("{done} of {total} images optimized")
                          .replace("{done}", String(optimizedItems.length))
                          .replace("{total}", String(imageItems.length))}
                  </span>
                  <span className="font-medium text-[var(--text-soft)]">
                    {formatBytes(totalOriginal)} →{" "}
                    <span className="font-bold text-emerald-600">
                      {formatBytes(totalEffective)}
                    </span>
                    {totalSavedPct > 0 && (
                      <span className="ml-1.5 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-600">
                        −{totalSavedPct}%
                      </span>
                    )}
                  </span>
                </div>
              ) : undefined,
            )
          ) : (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-xs text-[var(--text-muted)]">
              {t("No image")}
            </div>
          )}

          {renderOptButton(
            imageItems.length > 1
              ? t("Optimize {count} images").replace(
                  "{count}",
                  String(imageItems.length),
                )
              : t("Optimize this image"),
            imageItems.length === 0 ||
              !imageItems.some((item) => targetMimeFor(item)),
            () => runOptimization(imageItems),
          )}
        </div>

        {showOptimizerOverlay && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-[var(--surface)]/75 backdrop-blur-[1px]">
            <ImageIcon className="h-8 w-8 text-[var(--text-muted)]" />
            <p className="px-4 text-center text-sm font-medium text-[var(--text-soft)]">
              {forcedOverlayText ?? t("Upload image to use Image Optimizer")}
            </p>
          </div>
        )}
      </div>
    );
  };

  /* ------------------------- Edit-mode pieces ------------------------- */

  /** Large preview of the item being edited (top-left of the panel). */
  const renderEditPreview = (item: MediaItem) => {
    switch (item.mediaCategory) {
      case "image":
        return (
          <img
            src={item.effUrl || item.previewUrl}
            alt={item.altText || item.title || ""}
            loading="lazy"
            decoding="async"
            className="max-h-full max-w-full object-contain"
          />
        );
      case "video":
        return (
          <video
            src={item.previewUrl}
            preload="none"
            controls
            className="max-h-full max-w-full object-contain"
          />
        );
      case "audio":
        return <Music className="h-16 w-16 text-[var(--primary)]" />;
      case "model3d":
        return <Box className="h-16 w-16 text-[var(--text-soft)]" />;
      default:
        return <FileText className="h-16 w-16 text-[var(--text-muted)]" />;
    }
  };

  const renderEditPreviewPanel = () => (
    <div className="flex h-full min-h-0 flex-col rounded-xl border border-[var(--border)] bg-[var(--background)] p-3">
      <h3 className="shrink-0 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
        {t("Media Preview")}
      </h3>
      <div className="relative mt-3 flex h-44 min-h-0 flex-1 items-center justify-center overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)] md:h-auto">
        {currentItem ? (
          renderEditPreview(currentItem)
        ) : (
          <ImageIcon className="h-10 w-10 opacity-40 text-[var(--text-muted)]" />
        )}
        {/* The processed image carries the same ⚡ badge as the
            upload strip, so the conversion is visibly marked on the
            preview itself. */}
        {currentItem && badgeOf(currentItem)}
      </div>
      {currentItem && (
        <p className="mt-2 shrink-0 truncate text-center text-[11px] text-[var(--text-muted)]">
          {currentItem.title}
        </p>
      )}
    </div>
  );

  const renderUsedInPanel = () => {
    const usageTotal =
      usage.products.length + usage.brands.length + usage.categories.length;

    const openUsage = (type: MediaUsageType, id: string) => {
      if (onOpenUsage) {
        onOpenUsage(type, id);
      } else if (type === "product") {
        onOpenProduct?.(id);
      }
    };
    const canOpen = (type: MediaUsageType) =>
      Boolean(onOpenUsage || (type === "product" && onOpenProduct));

    // One flat list, same order as before: products, brands, categories.
    const entries: { type: MediaUsageType; entity: MediaUsageEntity }[] = [
      ...usage.products.map((entity) => ({
        type: "product" as MediaUsageType,
        entity,
      })),
      ...usage.brands.map((entity) => ({
        type: "brand" as MediaUsageType,
        entity,
      })),
      ...usage.categories.map((entity) => ({
        type: "category" as MediaUsageType,
        entity,
      })),
    ];

    const TYPE_META: Record<
      MediaUsageType,
      { label: string; Icon: React.ElementType }
    > = {
      product: { label: t("Product"), Icon: Package },
      brand: { label: t("Brand"), Icon: Award },
      category: { label: t("Category"), Icon: FolderTree },
    };

    // Status presentation: Published/Active get the filled orange tick
    // (echoing the upload cards' ticks); everything else (Draft,
    // Inactive, Pending Review…) gets the muted variant. The tooltip
    // carries the human-readable status title.
    const statusMeta = (type: MediaUsageType, raw?: string) => {
      const status = (
        raw || (type === "product" ? "draft" : "active")
      ).toLowerCase();
      return {
        positive: status === "published" || status === "active",
        label: status
          .replace(/_/g, " ")
          .replace(/\b\w/g, (c) => c.toUpperCase()),
      };
    };

    const badgeTooltip = (text: string, align: "left" | "right") => (
      <span
        data-tooltip={text}
        className={`pointer-events-none absolute top-full z-30 mt-1 whitespace-nowrap rounded bg-black/90 px-1.5 py-0.5 text-[9px] font-semibold text-white opacity-0 shadow transition-opacity duration-150 group-hover/badge:opacity-100 ${
          align === "left" ? "left-0" : "right-0"
        }`}
      >
        {text}
      </span>
    );

    const renderUsageCard = (
      type: MediaUsageType,
      entity: MediaUsageEntity,
    ) => {
      const { Icon: TypeIcon, label: typeLabel } = TYPE_META[type];
      const status = statusMeta(type, entity.status);
      return (
        <button
          key={`${type}-${entity._id}`}
          type="button"
          disabled={!canOpen(type)}
          onClick={() => openUsage(type, entity._id)}
          title={canOpen(type) ? t("Open {name} for editing").replace("{name}", entity.name) : entity.name}
          className={`relative h-24 w-24 shrink-0 overflow-hidden rounded-lg border-2 bg-[var(--background)] text-left transition-all ${
            canOpen(type)
              ? "cursor-pointer border-[var(--border)] hover:border-[var(--primary)]"
              : "cursor-default border-[var(--border)]"
          }`}
        >
          <span className="flex h-full w-full items-center justify-center overflow-hidden">
            {entity.image ? (
              <img
                src={entity.image}
                alt=""
                loading="lazy"
                decoding="async"
                className="h-full w-full object-cover"
              />
            ) : (
              <span className="text-xl font-bold text-[var(--text-muted)]">
                {(entity.name || "?").trim().charAt(0).toUpperCase()}
              </span>
            )}
          </span>

          {/* Status tick — top-left, where the upload cards keep theirs. */}
          <span className="group/badge absolute left-1.5 top-1.5 z-10">
            <span
              data-status={status.label}
              className={`flex h-5 w-5 items-center justify-center rounded-full border-2 transition-all ${
                status.positive
                  ? "border-[var(--primary)] bg-[var(--primary)] text-white"
                  : "border-gray-400 bg-white/90 text-gray-500"
              }`}
            >
              <Check size={12} strokeWidth={4} />
            </span>
            {badgeTooltip(status.label, "left")}
          </span>

          {/* Type chip — top-right corner icon. */}
          <span className="group/badge absolute right-1.5 top-1.5 z-10">
            <span className="flex h-5 w-5 items-center justify-center rounded-md bg-black/60 text-white">
              <TypeIcon size={11} />
            </span>
            {badgeTooltip(typeLabel, "right")}
          </span>

          {/* Name strip — same as the upload cards' filename strip. */}
          <span className="absolute inset-x-0 bottom-0 truncate bg-black/80 px-1.5 py-0.5 text-center text-[9px] text-[var(--text-soft)]">
            {entity.name}
          </span>
        </button>
      );
    };

    return (
      // py-2 (not the usual p-3): Row 1 is fixed at 145px, and the
      // 96px strip + its scrollbar padding needs the reclaimed 8px to
      // render at full height like the upload strip does in add mode.
      <div className="flex h-full min-h-0 flex-col rounded-xl border border-[var(--border)] bg-[var(--background)] px-3 py-2">
        <div className="flex shrink-0 items-center justify-between gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
            {t("Used In")}
          </h3>
          <span className="text-[11px] text-[var(--text-muted)]">
            {t(usageTotal === 1 ? "{count} link" : "{count} links").replace("{count}", String(usageTotal))}
          </span>
        </div>

        {usageLoading ? (
          <div className="mt-2 flex min-h-0 flex-1 items-center justify-center text-center">
            <p className="text-xs text-[var(--text-muted)]">{t("Loading…")}</p>
          </div>
        ) : usageTotal === 0 ? (
          <div className="mt-2 flex min-h-0 flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-[var(--border)] px-3 text-center">
            <p className="text-xs font-medium text-[var(--text)]">
              {t("Not used anywhere yet")}
            </p>
            <p className="mt-1 text-[11px] text-[var(--text-muted)]">
              {t("Products, brands and categories that use this media will appear here.")}
            </p>
          </div>
        ) : (
          <div
            className={`mt-2 flex shrink-0 gap-3 overflow-x-auto overflow-y-hidden pb-2 ${SCROLLBAR_CLASSES}`}
          >
            {entries.map(({ type, entity }) => renderUsageCard(type, entity))}
          </div>
        )}
      </div>
    );
  };

  /**
   * Edit-mode panel: the same format choice, result card and Optimize
   * button as add mode, for the one saved image. Until the button is
   * pressed the card shows the record's saved conversion (opening
   * Edit to change a title never touches the file); pressing it runs
   * the pipeline on the saved image, and on Save a smaller result
   * replaces the stored file behind the same record.
   */
  const renderEditOptimizationPanel = () => {
    const item = currentItem;
    const panelOpt: ImageOptimization = item?.opt ?? DEFAULT_OPT;
    const fileReady = Boolean(item?.file);
    const saved = item?.savedOptimization;
    const liveState = item && fileReady ? optStateOf(item) : null;
    const showSaved = Boolean(
      saved?.status && (liveState === "not-run" || liveState === null),
    );

    const savedCard = saved?.status ? (
      <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-xs">
        <p className="mb-1.5 max-w-full truncate font-medium text-[var(--text)]">
          {item?.title}
        </p>
        {saved.status === "optimized" ? (
          <>
            <p className="flex items-center gap-1.5 text-[13px] font-semibold text-emerald-600">
              <CheckCircle2 size={15} className="shrink-0" />
              {t("Optimized")}
              {typeof saved.savedPercent === "number" && saved.savedPercent > 0 && (
                <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-bold text-emerald-600">
                  −{saved.savedPercent}%
                </span>
              )}
            </p>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-[var(--text-muted)] line-through">
                {fileFacts(
                  formatWord(saved.originalFormat),
                  saved.originalSize,
                  saved.originalWidth,
                  saved.originalHeight,
                )}
              </span>
              <ArrowRight size={13} className="shrink-0 text-[var(--text-muted)]" />
              <span className="font-bold text-emerald-600">
                {fileFacts(
                  formatWord(saved.convertedFormat),
                  saved.convertedSize,
                  saved.convertedWidth,
                  saved.convertedHeight,
                )}
              </span>
            </div>
          </>
        ) : (
          <>
            <p className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]">
              <Check size={15} className="shrink-0" />
              {t("Already optimal")}
            </p>
            {saved.convertedFormat ? (
              <>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium text-[var(--text-soft)]">
                    {fileFacts(
                      formatWord(saved.originalFormat),
                      saved.originalSize,
                      saved.originalWidth,
                      saved.originalHeight,
                    )}
                  </span>
                  <ArrowRight size={13} className="shrink-0 text-[var(--text-muted)]" />
                  <span className="text-[var(--text-muted)]">
                    {fileFacts(
                      formatWord(saved.convertedFormat),
                      saved.convertedSize,
                      saved.convertedWidth,
                      saved.convertedHeight,
                    )}
                  </span>
                </div>
                <p className="mt-1 text-[var(--text-muted)]">
                  {t("The converted file was not smaller, so the original is kept — format and size stay as they are.")}
                </p>
              </>
            ) : (
              <p className="mt-1 text-[var(--text-muted)]">
                {t("Checked: {facts} — it cannot get smaller, so the original is kept.").replace(
                  "{facts}",
                  fileFacts(
                    formatWord(saved.originalFormat),
                    saved.originalSize,
                    saved.originalWidth,
                    saved.originalHeight,
                  ),
                )}
              </p>
            )}
          </>
        )}
        {saved.at && (
          <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
            {new Date(saved.at).toLocaleDateString()}
          </p>
        )}
      </div>
    ) : null;

    return (
      <div className="relative flex min-h-0 flex-col overflow-hidden rounded-xl border border-[var(--primary)] bg-[var(--primary)]/5">
        <div
          className={`flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 ${SCROLLBAR_CLASSES} ${
            fileReady ? "" : "pointer-events-none"
          }`}
        >
          {renderOptControls(panelOpt, applyEditOpt)}

          {!fileReady ? (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-xs font-medium text-[var(--text-muted)]">
              {editFileFailed
                ? t("The image file could not be loaded, so optimization is unavailable.")
                : t("Loading image…")}
            </div>
          ) : showSaved ? (
            savedCard
          ) : item ? (
            renderOptResultCard(
              item,
              liveState === "optimized" ? (
                <p className="mt-2.5 border-t border-dashed border-[var(--border)] pt-2 text-[11px] text-[var(--text-muted)]">
                  {t("On save, the saved file will be replaced with this optimized version.")}
                </p>
              ) : undefined,
            )
          ) : null}

          {renderOptButton(
            t("Optimize this image"),
            !fileReady || !item || !targetMimeFor(item),
            () => {
              if (item) runOptimization([item]);
            },
          )}
        </div>
      </div>
    );
  };

  /* ------------------------------ Render ------------------------------ */

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-3"
      {...backdrop}
    >
      <div className="w-full max-w-5xl rounded-xl overflow-hidden flex flex-col h-[95vh] sm:max-h-[90vh] shadow-[0_0_20px_color-mix(in_srgb,var(--primary)_15%,transparent)] bg-[var(--surface)] text-[var(--text)] border border-[var(--primary)]">
        {/* Header */}
        <div className="flex items-center justify-between p-3 shrink-0 border-b border-[var(--border)]">
          <div>
            <h2 className="text-base sm:text-lg font-semibold text-[var(--text)]">
              {mode === "edit" ? t("Edit Media Details") : t("Media Upload Panel")}
            </h2>
            <p className="text-[11px] sm:text-xs text-[var(--text-muted)]">
              {t("Strictly accepts Images, Videos, Audios, and Documents only.")}
            </p>
          </div>
          <Button variant="ghost" size="md" className="border-none close-x" onClick={onClose}>
            <X size={20} />
          </Button>
        </div>

        {mode === "edit" ? (
          /* ------------- Edit mode — the SAME panel shell as add mode -------------
             The same four blocks in the same 2×2 grid: media preview
             instead of the drop zone, "Used In" instead of the upload
             strip, a WORKING optimizer (it replaces the saved file on
             save), and the media details. No queue, no ticks, no
             Select All here. */
          <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3 lg:overflow-hidden">
            {errorMessage && (
              <div className="flex shrink-0 items-center gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                <AlertCircle size={16} className="shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* Row 1 — media preview | Used In (50/50). The fixed
                desktop height is the SAME as add mode's Row 1 (145px —
                the height the drop-zone/uploaded-images row renders at
                when the upload panel opens), so both modes share one
                geometry and Row 2 starts at the same Y in each. An
                earlier 300px height made this row twice as tall as
                add mode's and squeezed Row 2 at short viewports. */}
            <div className="grid shrink-0 gap-3 md:h-[145px] md:grid-cols-2">
              {renderEditPreviewPanel()}
              {renderUsedInPanel()}
            </div>

            {/* Row 2 — optimization | details (50/50) */}
            <div className="grid min-h-0 flex-1 gap-3 md:grid-cols-2">
              {currentItem?.mediaCategory === "image"
                ? renderEditOptimizationPanel()
                : renderOptimizationPanel(t("Image optimization applies to images only"))}
              {renderDetailsColumn("min-h-0")}
            </div>
          </div>
        ) : (
          /* ------------------------------ Add mode ------------------------------ */
          <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-3 lg:overflow-hidden">
            {errorMessage && (
              <div className="flex shrink-0 items-center gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-400">
                <AlertCircle size={16} className="shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* Row 1 — drop zone | uploaded images (50/50) */}
            <div className="grid shrink-0 gap-3 md:grid-cols-2">
              {renderDropZone("h-48 md:h-full")}
              {renderUploadedPanel()}
            </div>

            {/* Row 2 — optimization | details (50/50) */}
            <div className="grid min-h-0 flex-1 gap-3 md:grid-cols-2">
              {renderOptimizationPanel()}
              {renderDetailsColumn("min-h-0")}
            </div>
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3 shrink-0 bg-[var(--surface)] border-t border-[var(--border)]">
          <div className="flex min-w-0 items-center gap-3">
            {mode === "add" ? (
              <Button
                variant="danger"
                size="md"
                icon={Trash2}
                onClick={handleRemoveAll}
                disabled={mediaList.length === 0}
              >
                {t("Remove All")}
              </Button>
            ) : (
              <Button
                variant="danger"
                size="md"
                icon={Trash2}
                onClick={handleDeleteClick}
                disabled={!currentItem}
              >
                {t("Remove Media")}
              </Button>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <Button variant="ghost" size="md" onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button
              variant={`${currentItem? "primary":"ghost"}`}
              size="md"
              onClick={handleSaveClick}
              disabled={!currentItem || isPreparing}
            >
              {isPreparing ? t("Processing...") : t("Save Media Changes")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default MediaHandlerModal;
