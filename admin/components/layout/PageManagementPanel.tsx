"use client";

// Settings → Page Management: visual home-page builder.
// Left: controls grouped top-to-bottom as they appear on the store.
// Right: a live page map (phone/desktop) showing where everything
// sits — click a block to jump to its controls. Toggling, moving
// or editing updates the map instantly. One save writes the whole
// pageManagement section (contract unchanged).

import { useMemo, useRef, useState } from "react";
import {
  ArrowDown, ArrowUp, Eye, EyeOff, Megaphone, Monitor, Plus,
  Smartphone, Trash2,
} from "lucide-react";
import { useLanguage } from "@/services/i18n";
import {
  SettingsCard,
  SettingsInput,
  SettingsSaveButton,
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
  { id: "gradient", name: "Gradient" },
  { id: "dark", name: "Dark" },
  { id: "soft", name: "Soft" },
  { id: "outline", name: "Outline" },
  { id: "split", name: "Split" },
];

const PLACEMENTS = [
  { label: "Top of home page", value: "home-top" },
  { label: "Below hero", value: "below-hero" },
  { label: "Above Top Brands", value: "above-brands" },
  { label: "Above footer", value: "above-footer" },
];

const SECTION_DEFS = [
  { id: "hero", name: "Hero", desc: "Big opening banner with headline and Shop button" },
  { id: "categories", name: "Shop by category", desc: "Category tiles customers tap to browse" },
  { id: "deals", name: "Deals of the day", desc: "Discounted products with the deals banner" },
  { id: "arrivals", name: "New arrivals", desc: "Newest products added to the store" },
  { id: "bestsellers", name: "Best sellers", desc: "Featured products row" },
  { id: "finder", name: "Product finder", desc: "Help-me-choose product picker" },
  { id: "brands", name: "Top Brands", desc: "Brand logos, click filters the shop" },
  { id: "trust", name: "Trust row", desc: "Delivery, COD and returns promises" },
  { id: "faq", name: "FAQ", desc: "Common questions, one open at a time" },
  { id: "newsletter", name: "Newsletter", desc: "Email signup band" },
];

const PREBUILT: Omit<PromoBanner, "id" | "order" | "enabled">[] = [
  { template: "gradient", title: "Sale is live", subtitle: "Edit this text — up to 30% off selected products", ctaText: "Shop now", ctaLink: "/shop", placement: "below-hero" },
  { template: "dark", title: "New collection arrived", subtitle: "Edit this text — fresh stock just landed", ctaText: "Explore", ctaLink: "/shop?sort=newest", placement: "home-top" },
  { template: "soft", title: "Free delivery week", subtitle: "Edit this text — on all orders this week", ctaText: "Order now", ctaLink: "/shop", placement: "above-brands" },
  { template: "split", title: "Cash on Delivery", subtitle: "Edit this text — pay at your doorstep", ctaText: "Shop deals", ctaLink: "/shop", placement: "above-footer" },
];

function templateStyle(template: string): React.CSSProperties {
  const styles: Record<string, React.CSSProperties> = {
    gradient: { background: "linear-gradient(90deg, var(--primary), var(--secondary, var(--primary)))", color: "#fff" },
    dark: { background: "#17171f", color: "#fff" },
    soft: { background: "var(--primary-soft, var(--surface))", color: "var(--text)" },
    outline: { background: "transparent", color: "var(--text)", border: "1.5px solid var(--primary)" },
    split: { background: "var(--surface)", color: "var(--text)", border: "1px solid var(--border)" },
  };
  return styles[template] || styles.gradient;
}

function PromoPreview({ promo, compact = false }: { promo: PromoBanner; compact?: boolean }) {
  return (
    <div
      style={{
        borderRadius: 12, padding: compact ? "8px 10px" : "16px 18px",
        display: "flex", flexWrap: "wrap", alignItems: "center",
        gap: 10, justifyContent: "space-between", ...templateStyle(promo.template),
      }}
    >
      <div className="min-w-0">
        <p className={`truncate font-bold ${compact ? "text-xs" : "text-base"}`}>{promo.title || "Banner title"}</p>
        {!compact && <p className="truncate text-xs opacity-80">{promo.subtitle || "Banner subtitle"}</p>}
      </div>
      {promo.ctaText ? (
        <span className={`shrink-0 rounded-full bg-white font-bold text-black ${compact ? "px-2.5 py-1 text-[10px]" : "px-4 py-2 text-xs"}`}>
          {promo.ctaText}
        </span>
      ) : null}
    </div>
  );
}

export interface StoreProfileData {
  storeName?: string;
  storeTagline?: string;
  logo?: string;
  footerText?: string;
  storeEmail?: string;
  phone?: string;
  whatsapp?: string;
  workingHours?: string;
  socialFacebook?: string;
  socialInstagram?: string;
  socialTiktok?: string;
}

export default function PageManagementPanel({
  data,
  saving,
  onSave,
}: {
  data?: PageManagementData;
  saving: boolean;
  onSave: (value: PageManagementData, profilePatch: StoreProfileData) => void;
  general?: StoreProfileData;
}) {
  const { t } = useLanguage();
  const [device, setDevice] = useState<"phone" | "desktop">("phone");
  const [selected, setSelected] = useState<string>("announcement");
  const refs = useRef<Record<string, HTMLElement | null>>({});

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

  const addPromo = (preset: (typeof PREBUILT)[number]) => {
    const id = `promo-${Date.now()}`;
    setPromos((list) => [...list, { ...preset, id, enabled: true, order: list.length }]);
    setSelected(id);
    setTimeout(() => refs.current[id]?.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
  };

  const move = <T,>(list: T[], index: number, dir: -1 | 1): T[] => {
    const next = [...list];
    const target = index + dir;
    if (target < 0 || target >= next.length) return list;
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  };

  const movePromo = (id: string, dir: -1 | 1) =>
    setPromos((list) => {
      const index = list.findIndex((p) => p.id === id);
      if (index < 0) return list;
      const placement = list[index].placement;
      let target = index + dir;
      while (target >= 0 && target < list.length && list[target].placement !== placement) target += dir;
      if (target < 0 || target >= list.length) return list;
      const next = [...list];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });

  const jumpTo = (key: string) => {
    setSelected(key);
    refs.current[key]?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const save = () =>
    onSave({
      announcement,
      promos: promos.map((p, i) => ({ ...p, order: i })),
      sections: sections.map((s, i) => ({ ...s, order: i })),
      hero,
      newsletter,
      dealsTitle,
    }, {});

  const mapBlocks = useMemo(() => {
    type Block =
      | { kind: "announcement"; key: string }
      | { kind: "header"; key: string }
      | { kind: "promo"; key: string; promo: PromoBanner }
      | { kind: "section"; key: string; id: string; enabled: boolean }
      | { kind: "footer"; key: string };
    const blocks: Block[] = [{ kind: "announcement", key: "announcement" }, { kind: "header", key: "header" }];
    const at = (placement: string) =>
      promos.filter((p) => p.placement === placement)
        .forEach((promo) => blocks.push({ kind: "promo", key: promo.id, promo }));
    at("home-top");
    for (const section of sections) {
      if (section.id === "brands") at("above-brands");
      blocks.push({ kind: "section", key: `section-${section.id}`, id: section.id, enabled: section.enabled });
      if (section.id === "hero") at("below-hero");
    }
    at("above-footer");
    blocks.push({ kind: "footer", key: "footer" });
    return blocks;
  }, [promos, sections]);

  // Section 3 list: sections and promo banners together, in the
  // same top-to-bottom order customers see them (promos sit at
  // their placement, exactly like the page map).
  const sectionRows = useMemo(() => {
    type Row =
      | { kind: "section"; section: (typeof sections)[number]; index: number }
      | { kind: "promo"; promo: PromoBanner };
    const rows: Row[] = [];
    const at = (placement: string) =>
      promos.filter((p) => p.placement === placement)
        .forEach((promo) => rows.push({ kind: "promo", promo }));
    at("home-top");
    sections.forEach((section, index) => {
      if (section.id === "brands") at("above-brands");
      rows.push({ kind: "section", section, index });
      if (section.id === "hero") at("below-hero");
    });
    at("above-footer");
    return rows;
  }, [promos, sections]);

  const ring = (key: string) =>
    selected === key
      ? "outline-2 outline-[var(--primary)] outline-offset-1"
      : "outline-1 outline-transparent hover:outline-[var(--border)]";

  const choiceBtn = (active: boolean) =>
    `inline-flex items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-semibold transition ${
      active
        ? "border-[var(--primary)] bg-[var(--primary)] text-white"
        : "border-[var(--border)] text-[var(--text-soft)] hover:border-[var(--primary)]"
    }`;

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="space-y-6">
        <div ref={(el) => { refs.current.announcement = el; }}>
          <SettingsCard
            title="1 · Announcement Bar — very top of the store"
            description="The thin strip above the header. Automatic builds it from your shipping and Cash on Delivery settings."
          >
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={choiceBtn(announcement.enabled)}
                  onClick={() => setAnnouncement({ ...announcement, enabled: true })}><Eye size={15} /> {t("Show")}</button>
                <button type="button" className={choiceBtn(!announcement.enabled)}
                  onClick={() => setAnnouncement({ ...announcement, enabled: false })}><EyeOff size={15} /> {t("Hide")}</button>
                <span className="mx-1 h-5 w-px bg-[var(--border)]" />
                <button type="button" className={choiceBtn(announcement.mode === "auto")}
                  onClick={() => setAnnouncement({ ...announcement, mode: "auto" })}>{t("Automatic text")}</button>
                <button type="button" className={choiceBtn(announcement.mode === "custom")}
                  onClick={() => setAnnouncement({ ...announcement, mode: "custom" })}>{t("My own text")}</button>
              </div>
              {announcement.mode === "custom" && (
                <div className="grid gap-4 md:grid-cols-2">
                  <SettingsInput label="Announcement text" value={announcement.text}
                    placeholder="e.g. Eid Sale — up to 40% off"
                    onChange={(e) => setAnnouncement({ ...announcement, text: e.target.value })} />
                  <SettingsInput label="Link when clicked (optional)" value={announcement.link}
                    placeholder="/shop"
                    onChange={(e) => setAnnouncement({ ...announcement, link: e.target.value })} />
                </div>
              )}
              <div>
                <p className="mb-2 text-xs font-semibold text-[var(--text-soft)]">{t("Bar colour")}</p>
                <div className="flex flex-wrap gap-2">
                  {[
                    { value: "primary", label: "Primary colour", bg: "var(--primary)", fg: "#fff" },
                    { value: "dark", label: "Dark", bg: "#17171f", fg: "#fff" },
                    { value: "soft", label: "Soft tint", bg: "var(--primary-soft, var(--surface))", fg: "var(--text)" },
                  ].map((opt) => (
                    <button key={opt.value} type="button" onClick={() => setAnnouncement({ ...announcement, style: opt.value })}
                      className={`rounded-full px-4 py-2 text-xs font-bold ${announcement.style === opt.value ? "ring-2 ring-[var(--primary)] ring-offset-2 ring-offset-[var(--background)]" : ""}`}
                      style={{ background: opt.bg, color: opt.fg }}>
                      {t(opt.label)}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </SettingsCard>
        </div>

        <SettingsCard
          title="2 · Promo Banners — offers you place on the page"
          description="Pick a ready-made banner, edit only its text, then choose where it sits. Watch it appear in the page map on the right."
        >
          <div className="space-y-5">
            <div>
              <p className="mb-2 text-xs font-semibold text-[var(--text-soft)]">{t("Add a ready-made banner")}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {PREBUILT.map((preset) => (
                  <button key={preset.title} type="button" onClick={() => addPromo(preset)}
                    className="group text-left" aria-label={`${t("Add banner")}: ${preset.title}`}>
                    <PromoPreview promo={{ ...preset, id: "x", enabled: true, order: 0 }} compact />
                    <span className="mt-1 flex items-center gap-1 text-[11px] font-semibold text-[var(--primary)]">
                      <Plus size={12} /> {t("Add this banner")}
                    </span>
                  </button>
                ))}
              </div>
            </div>
            {promos.length === 0 && (
              <p className="text-sm text-[var(--text-muted)]">{t("No promo banners yet — add one above and it will show in the page map.")}</p>
            )}
            {promos.map((promo, index) => (
              <div key={promo.id} ref={(el) => { refs.current[promo.id] = el; }}
                className={`space-y-4 rounded-2xl border p-4 transition ${selected === promo.id ? "border-[var(--primary)]" : "border-[var(--border)]"}`}>
                <PromoPreview promo={promo} />
                <div>
                  <p className="mb-2 text-xs font-semibold text-[var(--text-soft)]">{t("Banner design")}</p>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                    {TEMPLATES.map((tpl) => (
                      <button key={tpl.id} type="button" onClick={() => patchPromo(promo.id, { template: tpl.id })}
                        className={`rounded-xl p-1.5 text-left ${promo.template === tpl.id ? "ring-2 ring-[var(--primary)]" : "ring-1 ring-[var(--border)]"}`}>
                        <span className="block rounded-lg px-2 py-2.5 text-[10px] font-bold" style={templateStyle(tpl.id)}>
                          {promo.title || "Sale"}
                        </span>
                        <span className="mt-1 block text-center text-[11px] font-semibold text-[var(--text-soft)]">{t(tpl.name)}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <p className="mb-2 text-xs font-semibold text-[var(--text-soft)]">{t("Where on the home page?")}</p>
                  <div className="flex flex-wrap gap-2">
                    {PLACEMENTS.map((pl) => (
                      <button key={pl.value} type="button" className={choiceBtn(promo.placement === pl.value)}
                        onClick={() => patchPromo(promo.id, { placement: pl.value })}>
                        {t(pl.label)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid gap-4 md:grid-cols-2">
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
                  <button type="button" className={choiceBtn(promo.enabled)}
                    onClick={() => patchPromo(promo.id, { enabled: !promo.enabled })}>
                    {promo.enabled ? <Eye size={13} className="mr-1 inline" /> : <EyeOff size={13} className="mr-1 inline" />}
                    {promo.enabled ? t("Showing on store") : t("Hidden")}
                  </button>
                  <span className="ml-auto flex gap-1.5">
                    <button type="button" aria-label={t("Move up")} onClick={() => setPromos(move(promos, index, -1))}
                      className="rounded-lg border border-[var(--border)] p-2.5 text-[var(--text-soft)]"><ArrowUp size={15} /></button>
                    <button type="button" aria-label={t("Move down")} onClick={() => setPromos(move(promos, index, 1))}
                      className="rounded-lg border border-[var(--border)] p-2.5 text-[var(--text-soft)]"><ArrowDown size={15} /></button>
                    <button type="button" aria-label={t("Delete banner")}
                      onClick={() => setPromos(promos.filter((p) => p.id !== promo.id))}
                      className="rounded-lg border border-[var(--border)] p-2.5 text-red-500"><Trash2 size={15} /></button>
                  </span>
                </div>
              </div>
            ))}
          </div>
        </SettingsCard>

        <SettingsCard
          title="3 · Home Page Sections — order and on/off"
          description="This is the home page from top to bottom, banners included. Use the arrows to move a section or banner; the page map updates instantly."
        >
          <ul className="space-y-2">
            {sectionRows.map((row, rowIndex) => {
              if (row.kind === "promo") {
                const promo = row.promo;
                const placement = PLACEMENTS.find((pl) => pl.value === promo.placement);
                const group = promos.filter((x) => x.placement === promo.placement);
                const groupIndex = group.findIndex((x) => x.id === promo.id);
                return (
                  <li key={promo.id}
                    className={`flex items-center gap-3 rounded-xl border border-dashed px-4 py-3 transition ${selected === promo.id ? "border-[var(--primary)]" : "border-[var(--border)]"} ${promo.enabled ? "" : "opacity-55"}`}>
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface)] text-xs font-bold text-[var(--text-soft)]">
                      {rowIndex + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text)]">
                        <Megaphone size={13} className="shrink-0 text-[var(--primary)]" />
                        <span className="truncate">{promo.title || t("Promo banner")}</span>
                        <span className="shrink-0 rounded-full bg-[var(--primary-soft,var(--surface))] px-2 py-0.5 text-[10px] font-bold text-[var(--primary)]">
                          {t("Banner")}
                        </span>
                      </span>
                      <span className="block truncate text-xs text-[var(--text-muted)]">
                        {t("Promo banner")} · {t(placement?.label || "")}
                      </span>
                    </span>
                    <button type="button" onClick={() => jumpTo(promo.id)}
                      className="shrink-0 rounded-full border border-[var(--border)] px-3 py-1.5 text-xs font-semibold text-[var(--text-soft)] hover:border-[var(--primary)]">
                      {t("Edit")}
                    </button>
                    <SettingsToggle label={promo.title || "Promo banner"} enabled={promo.enabled}
                      onChange={(enabled) => patchPromo(promo.id, { enabled })} />
                    <button type="button" aria-label={t("Move up")} disabled={groupIndex <= 0}
                      onClick={() => movePromo(promo.id, -1)}
                      className="rounded-lg border border-[var(--border)] p-2.5 text-[var(--text-soft)] disabled:opacity-35"><ArrowUp size={15} /></button>
                    <button type="button" aria-label={t("Move down")} disabled={groupIndex >= group.length - 1}
                      onClick={() => movePromo(promo.id, 1)}
                      className="rounded-lg border border-[var(--border)] p-2.5 text-[var(--text-soft)] disabled:opacity-35"><ArrowDown size={15} /></button>
                  </li>
                );
              }
              const { section, index } = row;
              const def = SECTION_DEFS.find((d) => d.id === section.id);
              return (
                <li key={section.id} ref={(el) => { refs.current[`section-${section.id}`] = el; }}
                  className={`flex items-center gap-3 rounded-xl border px-4 py-3 transition ${selected === `section-${section.id}` ? "border-[var(--primary)]" : "border-[var(--border)]"} ${section.enabled ? "" : "opacity-55"}`}>
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface)] text-xs font-bold text-[var(--text-soft)]">
                    {rowIndex + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-[var(--text)]">{t(def?.name || section.id)}</span>
                    <span className="block truncate text-xs text-[var(--text-muted)]">{t(def?.desc || "")}</span>
                  </span>
                  <SettingsToggle label={section.id} enabled={section.enabled}
                    onChange={(enabled) =>
                      setSections(sections.map((s) => (s.id === section.id ? { ...s, enabled } : s)))} />
                  <button type="button" aria-label={t("Move up")} onClick={() => setSections(move(sections, index, -1))}
                    className="rounded-lg border border-[var(--border)] p-2.5 text-[var(--text-soft)]"><ArrowUp size={15} /></button>
                  <button type="button" aria-label={t("Move down")} onClick={() => setSections(move(sections, index, 1))}
                    className="rounded-lg border border-[var(--border)] p-2.5 text-[var(--text-soft)]"><ArrowDown size={15} /></button>
                </li>
              );
            })}
          </ul>
          {promos.length === 0 && (
            <p className="mt-3 text-xs text-[var(--text-muted)]">
              {t("No banners yet — add one in Promo Banners above and it will appear in this list at its place.")}
            </p>
          )}
        </SettingsCard>

        <SettingsCard
          title="4 · Page Text — hero, deals and newsletter words"
          description="Leave a field empty to keep the automatic text. These words appear inside the sections above."
        >
          <div className="grid gap-4 md:grid-cols-2">
            <SettingsInput label="Hero headline" value={hero.title}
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

      <aside className="xl:sticky xl:top-6">
        <div className="rounded-2xl border border-[var(--border)] bg-[var(--background)] p-4">
          <div className="mb-1 flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-[var(--text)]">{t("Your home page")}</h3>
            <div className="flex rounded-full border border-[var(--border)] p-0.5">
              <button type="button" aria-label={t("Phone view")} onClick={() => setDevice("phone")}
                className={`rounded-full p-1.5 ${device === "phone" ? "bg-[var(--primary)] text-white" : "text-[var(--text-soft)]"}`}>
                <Smartphone size={14} />
              </button>
              <button type="button" aria-label={t("Desktop view")} onClick={() => setDevice("desktop")}
                className={`rounded-full p-1.5 ${device === "desktop" ? "bg-[var(--primary)] text-white" : "text-[var(--text-soft)]"}`}>
                <Monitor size={14} />
              </button>
            </div>
          </div>
          <p className="mb-3 text-xs text-[var(--text-muted)]">
            {t("Top to bottom, exactly as customers see it. Click any block to edit it.")}
          </p>
          <div className={`mx-auto space-y-1.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-2 transition-all ${device === "phone" ? "max-w-[240px]" : "max-w-full"}`}>
            {mapBlocks.map((block) => {
              if (block.kind === "announcement") {
                return (
                  <button key={block.key} type="button" onClick={() => jumpTo("announcement")}
                    className={`flex w-full items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[10px] font-bold ${ring(block.key)} ${announcement.enabled ? "" : "opacity-40 line-through"}`}
                    style={
                      announcement.style === "dark"
                        ? { background: "#17171f", color: "#fff" }
                        : announcement.style === "soft"
                          ? { background: "var(--primary-soft, var(--background))", color: "var(--text)" }
                          : { background: "var(--primary)", color: "#fff" }
                    }>
                    <Megaphone size={11} />
                    <span className="truncate">
                      {announcement.mode === "custom" && announcement.text ? announcement.text : t("Announcement bar")}
                    </span>
                  </button>
                );
              }
              if (block.kind === "header") {
                return (
                  <div key={block.key} className="flex items-center justify-between rounded-lg bg-[var(--background)] px-2.5 py-2 text-[10px] font-bold text-[var(--text)]">
                    <span>{t("Store logo")}</span>
                    <span className="font-medium text-[var(--text-muted)]">{t("Search · Cart")}</span>
                  </div>
                );
              }
              if (block.kind === "promo") {
                return (
                  <button key={block.key} type="button" onClick={() => jumpTo(block.key)}
                    className={`block w-full text-left ${ring(block.key)} rounded-xl ${block.promo.enabled ? "" : "opacity-40"}`}>
                    <PromoPreview promo={block.promo} compact />
                    {!block.promo.enabled && (
                      <span className="mt-0.5 block text-center text-[9px] font-semibold text-[var(--text-muted)]">{t("Hidden banner")}</span>
                    )}
                  </button>
                );
              }
              if (block.kind === "footer") {
                return (
                  <div key={block.key} className="rounded-lg bg-[var(--background)] px-2.5 py-2 text-center text-[10px] font-semibold text-[var(--text-muted)]">
                    {t("Footer")}
                  </div>
                );
              }
              const def = SECTION_DEFS.find((d) => d.id === block.id);
              const tall = block.id === "hero";
              return (
                <button key={block.key} type="button" onClick={() => jumpTo(block.key)}
                  className={`block w-full rounded-lg bg-[var(--background)] px-2.5 text-left ${ring(block.key)} ${tall ? "py-5" : "py-2.5"} ${block.enabled ? "" : "opacity-40"}`}>
                  <span className={`block font-bold text-[var(--text)] ${tall ? "text-xs" : "text-[11px]"} ${block.enabled ? "" : "line-through"}`}>
                    {block.id === "hero" && hero.title ? hero.title : t(def?.name || block.id)}
                  </span>
                  <span className="block truncate text-[9px] text-[var(--text-muted)]">
                    {block.enabled ? t(def?.desc || "") : t("Hidden — customers do not see this")}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="mt-3 text-center text-[11px] text-[var(--text-muted)]">
            {t("Changes show here instantly. Press Save to publish.")}
          </p>
        </div>
      </aside>
    </div>
  );
}
