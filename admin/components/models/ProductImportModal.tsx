"use client";

import React, { useRef, useState } from "react";
import { Download, FileUp, Lock, Upload, X } from "lucide-react";
import Button from "@/components/ui/Button";
import { apiClient, extractApiError } from "@/services/api";
import { toast } from "@/components/ui/Toast";
import { useBackdropClose } from "@/hooks/useBackdropClose";
import { useScrollLock } from "@/hooks/useScrollLock";
import { useLanguage } from "@/services/i18n";

interface ImportIssue {
  row: number;
  field: string;
  reason: string;
}

interface ImportReport {
  total: number;
  imported: number;
  failed: number;
  errors: ImportIssue[];
  warnings: ImportIssue[];
  products: { row: number; code?: string; name: string; sku: string; status: string }[];
  ignoredColumns?: string[];
}

/**
 * Product Import (Phase 9): bulk-create products from a .csv / .xlsx
 * file. The modal offers the downloadable template, explains the
 * accepted columns + rules, sends the picked file to
 * POST /products/import (the server parses and validates EVERY row),
 * and shows the honest result: imported count plus a per-row error
 * list (row + field + reason) that can also be downloaded as a CSV
 * report. Image problems arrive as warnings — those rows imported
 * without the broken image.
 *
 * Show-don't-remove: without the Products CREATE permission the modal
 * still opens and shows a locked notice instead of the form; the
 * server enforces the same permission regardless (403).
 */
export const ProductImportModal: React.FC<{
  open: boolean;
  canCreate: boolean;
  onClose: () => void;
  onImported: () => void;
}> = ({ open, canCreate, onClose, onImported }) => {
  const { t } = useLanguage();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<ImportReport | null>(null);

  // Shared popup rule: the page behind locks its scroll, and a
  // backdrop press (or Escape) closes — a close is a cancel, and it
  // stays disabled while an import is in flight.
  useScrollLock(open);
  const backdrop = useBackdropClose(onClose, open && !busy);

  if (!open) return null;

  const downloadTemplate = async () => {
    try {
      const response = await apiClient.get("/products/import/template", {
        responseType: "blob",
      });
      const url = URL.createObjectURL(response.data as Blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "product-import-template.csv";
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(extractApiError(error));
    }
  };

  const handleFile = async (file: File) => {
    setFileName(file.name);
    setReport(null);
    if (file.size > 5 * 1024 * 1024) {
      toast.error(t("The file is too large. The maximum size is 5 MB."));
      return;
    }
    setBusy(true);
    try {
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const { data } = await apiClient.post<ImportReport>("/products/import", {
        fileName: file.name,
        dataBase64,
      });
      setReport(data);
      // Toast rule: main point only — the counts, never the row detail.
      if (data.failed > 0) {
        toast.error(
          t("{imported} products imported, {failed} rows failed.")
            .replace("{imported}", String(data.imported))
            .replace("{failed}", String(data.failed)),
        );
      } else {
        toast.success(
          t("{imported} products imported.").replace("{imported}", String(data.imported)),
        );
      }
      if (data.imported > 0) onImported();
    } catch (error) {
      toast.error(extractApiError(error));
    } finally {
      setBusy(false);
    }
  };

  const downloadReport = () => {
    if (!report) return;
    const escape = (value: string | number) => {
      const text = String(value ?? "");
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const lines = [
      ["Row", "Type", "Field", "Reason"].join(","),
      ...report.errors.map((e) => [e.row, "Error", e.field, e.reason].map(escape).join(",")),
      ...report.warnings.map((w) => [w.row, "Warning", w.field, w.reason].map(escape).join(",")),
    ];
    const url = URL.createObjectURL(new Blob([lines.join("\r\n")], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "product-import-report.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-2 sm:p-4 bg-black/50 backdrop-blur-xs animate-in fade-in duration-200"
      {...backdrop}
    >
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-xl bg-[var(--surface)] text-[var(--text)] shadow-2xl">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-5 py-4">
          <h2 className="text-base font-semibold">{t("Import Products")}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("Close")}
            className="cursor-pointer text-[var(--text-muted)] hover:text-[var(--text)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-4">
          {!canCreate ? (
            <div className="flex items-start gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-4">
              <Lock className="mt-0.5 h-5 w-5 shrink-0 text-[var(--text-muted)]" />
              <p className="text-sm">{t("You don't have permission to import products.")}</p>
            </div>
          ) : (
            <>
              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-4 text-sm space-y-1.5">
                <p className="font-medium">{t("How product import works")}</p>
                <p>{t("Columns: name, sku, description, category, brand, price, comparePrice, costPrice, stock, lowStockThreshold, weight, tags, images, status.")}</p>
                <p>{t("Required: name, sku, description, category and price. Category must be an existing subcategory, by name or slug — main categories are rejected.")}</p>
                <p>{t("Brand is optional and must already exist. Products are created as drafts unless the status column says otherwise. Image URLs are separated with | — a broken image is skipped with a warning, the product still imports.")}</p>
                <p>{t("Up to 1000 rows and 5 MB per import.")}</p>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <Button variant="secondary" icon={Download} onClick={downloadTemplate}>
                  {t("Download Template")}
                </Button>
                <Button
                  variant="primary"
                  icon={busy ? undefined : Upload}
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {busy ? t("Importing...") : t("Choose File")}
                </Button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.xlsx"
                  className="hidden"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void handleFile(file);
                  }}
                />
                {fileName && (
                  <span className="inline-flex items-center gap-1.5 text-sm text-[var(--text-muted)]">
                    <FileUp className="h-4 w-4" /> {fileName}
                  </span>
                )}
              </div>

              {report && (
                <div className="space-y-3">
                  <p className="text-sm font-medium">
                    {t("{imported} of {total} products imported. {failed} rows failed.")
                      .replace("{imported}", String(report.imported))
                      .replace("{total}", String(report.total))
                      .replace("{failed}", String(report.failed))}
                  </p>
                  {report.ignoredColumns?.length ? (
                    <p className="text-sm text-[var(--text-muted)]">
                      {t("Ignored columns:")} {report.ignoredColumns.join(", ")}
                    </p>
                  ) : null}
                  {(report.errors.length > 0 || report.warnings.length > 0) && (
                    <>
                      <div className="max-h-56 overflow-y-auto rounded-lg border border-[var(--border)]">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="border-b border-[var(--border)] text-left text-[var(--text-muted)]">
                              <th className="px-3 py-2 font-medium">{t("Row")}</th>
                              <th className="px-3 py-2 font-medium">{t("Field")}</th>
                              <th className="px-3 py-2 font-medium">{t("Reason")}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {report.errors.map((issue, i) => (
                              <tr key={`e-${i}`} className="border-b border-[var(--border)] last:border-0">
                                <td className="px-3 py-2">{issue.row}</td>
                                <td className="px-3 py-2">{issue.field}</td>
                                <td className="px-3 py-2 text-red-600">{issue.reason}</td>
                              </tr>
                            ))}
                            {report.warnings.map((issue, i) => (
                              <tr key={`w-${i}`} className="border-b border-[var(--border)] last:border-0">
                                <td className="px-3 py-2">{issue.row}</td>
                                <td className="px-3 py-2">{issue.field}</td>
                                <td className="px-3 py-2 text-amber-600">
                                  {t("Warning:")} {issue.reason}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <Button variant="secondary" icon={Download} onClick={downloadReport}>
                        {t("Download Report")}
                      </Button>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

export default ProductImportModal;
