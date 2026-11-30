"use client";

import React from "react";
import { PlusCircle, Trash2, Wand2 } from "lucide-react";
import Button from "@/components/ui/Button";
import { useLanguage } from "@/services/i18n";

/**
 * The product form's Variants section (Phase 10): an opt-in toggle,
 * option-group rows (a name plus comma-separated options), a
 * Generate Combinations button that builds the cartesian product —
 * preserving the price/stock/SKU of combinations whose label already
 * exists, so re-generating after an option tweak never wipes entered
 * numbers — and a per-combination table (label read-only, SKU, price,
 * stock). The value is a DRAFT shape; services/resourceRegistry turns
 * it into the API's `variants` + `variantItems` pair on save, and the
 * server derives the product's price (cheapest combination) and stock
 * (the combinations' sum) from it.
 */
export interface VariantGroupDraft {
  name: string;
  optionsText: string;
}

export interface VariantItemDraft {
  label: string;
  selections: { name: string; option: string }[];
  sku: string;
  price: number | string;
  stock: number | string;
}

export interface VariantsDraft {
  enabled: boolean;
  groups: VariantGroupDraft[];
  items: VariantItemDraft[];
}

export const emptyVariantsDraft = (): VariantsDraft => ({
  enabled: false,
  groups: [{ name: "", optionsText: "" }],
  items: [],
});

const parseOptions = (text: string): string[] => [
  ...new Set(
    String(text || "")
      .split(",")
      .map((option) => option.trim())
      .filter(Boolean),
  ),
];

const labelOf = (selections: { name: string; option: string }[]) =>
  selections.map((s) => `${s.name}: ${s.option}`).join(", ");

const inputClass =
  "h-[34px] px-2.5 bg-[var(--surface-muted)] border border-[var(--border)] rounded-lg outline-none text-xs text-[var(--text)] focus:border-[var(--primary)] transition-colors";

export default function ProductVariantsField({
  value,
  onChange,
}: {
  value: VariantsDraft | undefined;
  onChange: (next: VariantsDraft) => void;
}) {
  const { t } = useLanguage();
  const draft: VariantsDraft = value && typeof value === "object"
    ? {
        enabled: Boolean(value.enabled),
        groups: Array.isArray(value.groups) && value.groups.length ? value.groups : [{ name: "", optionsText: "" }],
        items: Array.isArray(value.items) ? value.items : [],
      }
    : emptyVariantsDraft();

  const set = (patch: Partial<VariantsDraft>) => onChange({ ...draft, ...patch });

  const updateGroup = (index: number, patch: Partial<VariantGroupDraft>) =>
    set({ groups: draft.groups.map((g, i) => (i === index ? { ...g, ...patch } : g)) });

  const generate = () => {
    const groups = draft.groups
      .map((g) => ({ name: g.name.trim(), options: parseOptions(g.optionsText) }))
      .filter((g) => g.name && g.options.length);
    if (!groups.length) return;
    let combos: { name: string; option: string }[][] = [[]];
    for (const group of groups) {
      combos = combos.flatMap((combo) =>
        group.options.map((option) => [...combo, { name: group.name, option }]),
      );
    }
    const previous = new Map(draft.items.map((item) => [item.label, item]));
    set({
      items: combos.map((selections) => {
        const label = labelOf(selections);
        const kept = previous.get(label);
        return {
          label,
          selections,
          sku: kept?.sku ?? "",
          price: kept?.price ?? "",
          stock: kept?.stock ?? "",
        };
      }),
    });
  };

  const updateItem = (index: number, patch: Partial<VariantItemDraft>) =>
    set({ items: draft.items.map((item, i) => (i === index ? { ...item, ...patch } : item)) });

  return (
    <div>
      <label className="flex items-center gap-2.5 cursor-pointer select-none">
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={(e) => set({ enabled: e.target.checked })}
          className="h-4 w-4 accent-[var(--primary)]"
        />
        <span className="text-xs font-bold text-[var(--text)]">
          {t("This product has variants (size, colour...)")}
        </span>
      </label>

      {draft.enabled && (
        <div className="mt-3 space-y-4">
          <p className="text-[11px] text-[var(--text-muted)]">
            {t("When variants are on, each combination carries its own price and stock. The product's price becomes the cheapest combination and its stock the combinations' total.")}
          </p>

          <div>
            <div className="flex items-center justify-between mb-1 gap-2">
              <span className="font-bold text-[var(--text)] text-xs">{t("Option Groups")}</span>
              <Button
                variant="ghost"
                size="sm"
                type="button"
                icon={PlusCircle}
                onClick={() => set({ groups: [...draft.groups, { name: "", optionsText: "" }] })}
              >
                {t("Add Group")}
              </Button>
            </div>
            <div className="space-y-2">
              {draft.groups.map((group, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <input
                    type="text"
                    placeholder={t("Group name (e.g. Size)")}
                    value={group.name}
                    onChange={(e) => updateGroup(idx, { name: e.target.value })}
                    className={`${inputClass} w-40 shrink-0`}
                  />
                  <input
                    type="text"
                    placeholder={t("Options, separated by commas (e.g. S, M, L)")}
                    value={group.optionsText}
                    onChange={(e) => updateGroup(idx, { optionsText: e.target.value })}
                    className={`${inputClass} flex-1 min-w-0`}
                  />
                  <Button
                    variant="danger"
                    size="sm"
                    type="button"
                    icon={Trash2}
                    disabled={draft.groups.length <= 1}
                    onClick={() => set({ groups: draft.groups.filter((_, i) => i !== idx) })}
                    aria-label={t("Delete row")}
                    className="h-[34px] w-[34px] shrink-0"
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3">
            <Button variant="secondary" size="sm" type="button" icon={Wand2} onClick={generate}>
              {t("Generate Combinations")}
            </Button>
            {draft.items.length > 0 && (
              <span className="text-[11px] text-[var(--text-muted)]">
                {t("{count} combinations").replace("{count}", String(draft.items.length))}
              </span>
            )}
          </div>

          {draft.items.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[10px] font-bold uppercase tracking-wide text-[var(--text-muted)]">
                    <th className="pb-1 pr-2">{t("Variant")}</th>
                    <th className="pb-1 pr-2 w-36">{t("SKU")}</th>
                    <th className="pb-1 pr-2 w-24">{t("Price")}</th>
                    <th className="pb-1 pr-2 w-24">{t("Stock")}</th>
                    <th className="pb-1 w-9" />
                  </tr>
                </thead>
                <tbody>
                  {draft.items.map((item, idx) => (
                    <tr key={item.label}>
                      <td className="py-1 pr-2 font-medium text-[var(--text)]">{item.label}</td>
                      <td className="py-1 pr-2">
                        <input
                          type="text"
                          value={item.sku}
                          placeholder={t("Auto if blank")}
                          onChange={(e) => updateItem(idx, { sku: e.target.value })}
                          className={`${inputClass} w-full`}
                        />
                      </td>
                      <td className="py-1 pr-2">
                        <input
                          type="number"
                          min={0}
                          step={0.01}
                          value={item.price}
                          onChange={(e) => updateItem(idx, { price: e.target.value })}
                          className={`${inputClass} w-full`}
                        />
                      </td>
                      <td className="py-1 pr-2">
                        <input
                          type="number"
                          min={0}
                          step={1}
                          value={item.stock}
                          onChange={(e) => updateItem(idx, { stock: e.target.value })}
                          className={`${inputClass} w-full`}
                        />
                      </td>
                      <td className="py-1">
                        <Button
                          variant="danger"
                          size="sm"
                          type="button"
                          icon={Trash2}
                          onClick={() => set({ items: draft.items.filter((_, i) => i !== idx) })}
                          aria-label={t("Delete row")}
                          className="h-[34px] w-[34px] shrink-0"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
