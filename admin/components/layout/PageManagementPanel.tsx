"use client";

// Settings → Page Management: announcement bar, prebuilt promo
// banners (pick a template, edit the text, choose placement),
// home-page section visibility + order, hero/newsletter copy.
// One save writes the whole pageManagement section.

import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import Button from "@/components/ui/Button";
import { useLanguage } from "@/services/i18n";
import {
  SettingsCard,
  SettingsInput,
  SettingsSaveButton,
  SettingsSelect,
  SettingsToggle,
} from "./SettingsControls";

export interface PromoBanner {
  id: string;
  template: string;
  title: string;
  subtitle: string;
  ctaText: string;
  ctaLink: string;
  placement: string;
  enabled: boolean;
  order: number;
}

export interface PageManagementData {
  announcement?: { enabled?: boolean; mode?: string; text?: string; link?: string; style?: string };
  promos?: PromoBanner[];
  sections?: { id: string; enabled?: boolean; order?: number }[];
  hero?: { title?: string; subtitle?: string; ctaText?: string; ctaLink?: string };
  newsletter?: { enabled?: boolean; title?: string; text?: string };
  dealsTitle?: string;
}

const TEMPLATES = [
  { id: "gradient", name: "Gradient Banner", hint: "Primary gradient, white button" },
  { id: "dark", name: "Dark Banner", hint: "Dark panel, primary button" },
  { id: "soft", name: "Soft Banner", hint: "Light tint, quiet look" },
  { id: "outline", name: "Outline Banner", hint: "Border only, minimal" },
  { id: "split", name: "Split Banner", hint: "Text left, button right" },
];

const PLACEMENTS = [
  { label: "Top of home page", value: "home-top" },
  { label: "Below hero", value: "below-hero" },
  { label: "Above Top Brands", value: "above-brands" },
  { label: "Above footer", value: "above-footer" },
];

const SECTION_DEFS = [
  { id: "hero", name: "Hero" },
  { id: "categories", name: "Shop by category" },
  { id: "deals", name: "Deals of the day" },
  { id: "arrivals", name: "New arrivals" },
  { id: "bestsellers", name: "Best sellers" },
  { id: "finder", name: "Product finder" },
  { id: "brands", name: "Top Brands" },
  { id: "trust", name: "Trust row" },
  { id: "faq", name: "FAQ" },
  { id: "newsletter", name: "Newsletter" },
];

const PREBUILT: Omit<PromoBanner, "id" | "order" | "enabled">[] = [
  { template: "gradient", title: "Sale is live", subtitle: "Edit this text — up to 30% off selected products", ctaText: "Shop now", ctaLink: "/shop", placement: "below-hero" },
  { template: "dark", title: "New collection arrived", subtitle: "Edit this text — fresh stock just landed", ctaText: "Explore", ctaLink: "/shop?sort=newest", placement: "home-top" },
  { template: "soft", title: "Free delivery week", subtitle: "Edit this text — on all orders this week", ctaText: "Order now", ctaLink: "/shop", placement: "above-brands" },
  { template: "split", title: "Cash on Delivery", subtitle: "Edit this text — pay at your doorstep", ctaText: "Shop deals", ctaLink: "/shop", placement: "above-footer" },
];

function PromoPreview({ promo }: { promo: PromoBanner }) {
  const base: React.CSSProperties = {
    borderRadius: 14, padding: "16px 18px", display: "flex", flexWrap: "wrap",
    alignItems: "center", gap: 12, justifyContent: "space-between",
  };
  const styles: Record<string, React.CSSProperties> = {
    gradient: { background: "linear-gradient(90deg, var(--primary), var(--secondary, var(--primary)))", color: "#fff" },
    dark: { background: "#17171f", color: "#fff" },
    soft: { background: "var(--primary-soft, var(--surface))", color: "var(--text)" },
    outline: { background: "transparent", color: "var(--text)", border: "1.5px solid var(--primary)" },
    split: { background: "var(--surface)", color: "var(--text)", border: "1px solid var(--border)" },
  };
  return (
    <div style={{ ...base, ...(styles[promo.template] || styles.gradient) }}>
      <div className="min-w-0">
        <p className="truncate text-base font-bold">{promo.title || "Banner title"}</p>
        <p className="truncate text-xs opacity-80">{promo.subtitle || "Banner subtitle"}</p>
      </div>
      {promo.ctaText ? (
        <span className="shrink-0 rounded-full bg-white px-4 py-2 text-xs font-bold text-black">
          {promo.ctaText}
        </span>
      ) : null}
    </div>
  );
}

export default function PageManagementPanel({
  data,
  saving,
  onSave,
}: {
  data?: PageManagementData;
  saving: boolean;
  onSave: (value: PageManagementData) => void;
}) {
  const { t } = useLanguage();
  const [announcement, setAnnouncement] = useState({
    enabled: data?.announcement?.enabled !== false,
    mode: data?.announcement?.mode === "custom" ? "custom" : "auto",
    text: data?.announcement?.text || "",
    link: data?.announcement?.link || "",
    style: data?.announcement?.style || "primary",
  });
  const [promos, setPromos] = useState<PromoBanner[]>(
    [...(data?.promos || [])].sort((a, b) => (a.order || 0) - (b.order || 0)),
  );
  const [sections, setSections] = useState(() => {
    const saved = [...(data?.sections || [])].sort((a, b) => (a.order || 0) - (b.order || 0));
    const byId = new Map(saved.map((s) => [s.id, s]));
    const ordered = saved
      .filter((s) => SECTION_DEFS.some((d) => d.id === s.id))
      .map((s) => ({ id: s.id, enabled: s.enabled !== false }));
    for (const def of SECTION_DEFS) {
      if (!byId.has(def.id)) ordered.push({ id: def.id, enabled: true });
    }
    return ordered;
  });
  const [hero, setHero] = useState({
    title: data?.hero?.title || "", subtitle: data?.hero?.subtitle || "",
    ctaText: data?.hero?.ctaText || "", ctaLink: data?.hero?.ctaLink || "",
  });
  const [newsletter, setNewsletter] = useState({
    enabled: data?.newsletter?.enabled !== false,
    title: data?.newsletter?.title || "", text: data?.newsletter?.text || "",
  });
  const [dealsTitle, setDealsTitle] = useState(data?.dealsTitle || "");

  const patchPromo = (id: string, patch: Partial<PromoBanner>) =>
    setPromos((list) => list.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  const addPromo = (preset: (typeof PREBUILT)[number]) =>
    setPromos((list) => [
      ...list,
      { ...preset, id: `promo-${Date.now()}`, enabled: true, order: list.length },
    ]);

  const move = <T,>(list: T[], index: number, dir: -1 | 1): T[] => {
    const next = [...list];
    const target = index + dir;
    if (target < 0 || target >= next.length) return list;
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  };

  const save = () =>
    onSave({
      announcement,
      promos: promos.map((p, i) => ({ ...p, order: i })),
      sections: sections.map((s, i) => ({ ...s, order: i })),
      hero,
      newsletter,
      dealsTitle,
    });

  return (
    <div className="space-y-6">
      <SettingsCard
        title="Announcement Bar"
        description="The thin bar at the very top of the store. Automatic mode builds it from your shipping and Cash on Delivery settings."
      >
        <div className="space-y-4">
          <label className="flex items-center justify-between gap-3 text-sm font-medium text-[var(--text)]">
            {t("Show announcement bar")}
            <SettingsToggle label="Show announcement bar" enabled={announcement.enabled}
              onChange={(enabled) => setAnnouncement({ ...announcement, enabled })} />
          </label>
          <div className="grid gap-4 md:grid-cols-2">
            <SettingsSelect label="Mode" value={announcement.mode}
              options={[{ label: "Automatic (shipping + COD)", value: "auto" }, { label: "Custom text", value: "custom" }]}
              onChange={(mode) => setAnnouncement({ ...announcement, mode })} />
            <SettingsSelect label="Style" value={announcement.style}
              options={[{ label: "Primary colour", value: "primary" }, { label: "Dark", value: "dark" }, { label: "Soft tint", value: "soft" }]}
              onChange={(style) => setAnnouncement({ ...announcement, style })} />
            {announcement.mode === "custom" && (
              <>
                <SettingsInput label="Announcement text" value={announcement.text}
                  placeholder="e.g. Eid Sale — up to 40% off"
                  onChange={(e) => setAnnouncement({ ...announcement, text: e.target.value })} />
                <SettingsInput label="Link (optional)" value={announcement.link}
                  placeholder="/shop"
                  onChange={(e) => setAnnouncement({ ...announcement, link: e.target.value })} />
              </>
            )}
          </div>
        </div>
      </SettingsCard>

      <SettingsCard
        title="Promo Banners"
        description="Ready-made banners — add one, edit only the text, choose where it sits on the home page. Only switched-on banners show."
      >
        <div className="space-y-5">
          <div className="flex flex-wrap gap-2">
            {PREBUILT.map((preset) => (
              <Button key={preset.title} variant="secondary" icon={Plus} onClick={() => addPromo(preset)}>
                {t(preset.title)}
              </Button>
            ))}
          </div>
          {promos.length === 0 && (
            <p className="text-sm text-[var(--text-muted)]">{t("No promo banners yet. Add a ready-made one above.")}</p>
          )}
          {promos.map((promo, index) => (
            <div key={promo.id} className="space-y-4 rounded-xl border border-[var(--border)] p-4">
              <PromoPreview promo={promo} />
              <div className="grid gap-4 md:grid-cols-2">
                <SettingsSelect label="Template" value={promo.template}
                  options={TEMPLATES.map((tpl) => ({ label: `${tpl.name} — ${tpl.hint}`, value: tpl.id }))}
                  onChange={(template) => patchPromo(promo.id, { template })} />
                <SettingsSelect label="Placement" value={promo.placement}
                  options={PLACEMENTS}
                  onChange={(placement) => patchPromo(promo.id, { placement })} />
                <SettingsInput label="Title" value={promo.title}
                  onChange={(e) => patchPromo(promo.id, { title: e.target.value })} />
                <SettingsInput label="Subtitle" value={promo.subtitle}
                  onChange={(e) => patchPromo(promo.id, { subtitle: e.target.value })} />
                <SettingsInput label="Button text" value={promo.ctaText}
                  onChange={(e) => patchPromo(promo.id, { ctaText: e.target.value })} />
                <SettingsInput label="Button link" value={promo.ctaLink} placeholder="/shop"
                  onChange={(e) => patchPromo(promo.id, { ctaLink: e.target.value })} />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2 text-sm font-medium text-[var(--text)]">
                  {t("Show on store")}
                  <SettingsToggle label="Show on store" enabled={promo.enabled}
                    onChange={(enabled) => patchPromo(promo.id, { enabled })} />
                </label>
                <span className="ml-auto flex gap-1.5">
                  <button type="button" aria-label={t("Move up")} onClick={() => setPromos(move(promos, index, -1))}
                    className="rounded-lg border border-[var(--border)] p-2 text-[var(--text-soft)]"><ArrowUp size={14} /></button>
                  <button type="button" aria-label={t("Move down")} onClick={() => setPromos(move(promos, index, 1))}
                    className="rounded-lg border border-[var(--border)] p-2 text-[var(--text-soft)]"><ArrowDown size={14} /></button>
                  <button type="button" aria-label={t("Delete banner")}
                    onClick={() => setPromos(promos.filter((p) => p.id !== promo.id))}
                    className="rounded-lg border border-[var(--border)] p-2 text-red-500"><Trash2 size={14} /></button>
                </span>
              </div>
            </div>
          ))}
        </div>
      </SettingsCard>

      <SettingsCard
        title="Home Page Layout"
        description="Switch home sections on or off and change their order. The deals banner follows the Deals section."
      >
        <ul className="space-y-2">
          {sections.map((section, index) => (
            <li key={section.id}
              className="flex items-center gap-3 rounded-xl border border-[var(--border)] px-4 py-3">
              <span className="flex-1 text-sm font-medium text-[var(--text)]">
                {t(SECTION_DEFS.find((d) => d.id === section.id)?.name || section.id)}
              </span>
              <SettingsToggle label={section.id} enabled={section.enabled}
                onChange={(enabled) =>
                  setSections(sections.map((s) => (s.id === section.id ? { ...s, enabled } : s)))} />
              <button type="button" aria-label={t("Move up")} onClick={() => setSections(move(sections, index, -1))}
                className="rounded-lg border border-[var(--border)] p-2 text-[var(--text-soft)]"><ArrowUp size={14} /></button>
              <button type="button" aria-label={t("Move down")} onClick={() => setSections(move(sections, index, 1))}
                className="rounded-lg border border-[var(--border)] p-2 text-[var(--text-soft)]"><ArrowDown size={14} /></button>
            </li>
          ))}
        </ul>
      </SettingsCard>

      <SettingsCard
        title="Page Text"
        description="Leave a field empty to keep the automatic text. Deals title replaces “Deals of the day”."
      >
        <div className="grid gap-4 md:grid-cols-2">
          <SettingsInput label="Hero title" value={hero.title}
            placeholder="Fresh stock, fair prices, delivered to your home"
            onChange={(e) => setHero({ ...hero, title: e.target.value })} />
          <SettingsInput label="Hero subtitle" value={hero.subtitle}
            onChange={(e) => setHero({ ...hero, subtitle: e.target.value })} />
          <SettingsInput label="Hero button text" value={hero.ctaText} placeholder="Shop now"
            onChange={(e) => setHero({ ...hero, ctaText: e.target.value })} />
          <SettingsInput label="Hero button link" value={hero.ctaLink} placeholder="/shop"
            onChange={(e) => setHero({ ...hero, ctaLink: e.target.value })} />
          <SettingsInput label="Deals banner title" value={dealsTitle} placeholder="Deals of the day"
            onChange={(e) => setDealsTitle(e.target.value)} />
          <label className="flex items-center justify-between gap-3 text-sm font-medium text-[var(--text)]">
            {t("Show newsletter band")}
            <SettingsToggle label="Show newsletter band" enabled={newsletter.enabled}
              onChange={(enabled) => setNewsletter({ ...newsletter, enabled })} />
          </label>
          <SettingsInput label="Newsletter title" value={newsletter.title}
            onChange={(e) => setNewsletter({ ...newsletter, title: e.target.value })} />
          <SettingsInput label="Newsletter text" value={newsletter.text}
            onChange={(e) => setNewsletter({ ...newsletter, text: e.target.value })} />
        </div>
        <SettingsSaveButton onSave={save} saving={saving} />
      </SettingsCard>
    </div>
  );
}
