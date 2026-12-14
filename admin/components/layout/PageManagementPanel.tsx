"use client";

// Settings → Page Management: visual home-page builder.
// Left: controls grouped top-to-bottom as they appear on the store.
// Right: a live page map (phone/desktop) showing where everything
// sits — click a block to jump to its controls. Toggling, moving
// or editing updates the map instantly. One save writes the whole
// pageManagement section (contract unchanged).

import { useMemo, useRef, useState } from "react";
import {
  ArrowDown, ArrowUp, Copy, Eye, EyeOff, GripVertical, Megaphone,
  Monitor, Pencil, Plus, RotateCcw, Smartphone, Trash2, X,
} from "lucide-react";
import { confirmDialog } from "@/components/ui/ConfirmDialog";
import { useLanguage } from "@/services/i18n";
import {
  SettingsCard,
  SettingsInput,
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

const LINK_SUGGESTIONS = [
  { label: "Shop all", value: "/shop" },
  { label: "Newest", value: "/shop?sort=newest" },
  { label: "Deals", value: "/shop?sort=discount" },
  { label: "Categories", value: "/categories" },
];

/** Mini skeleton inside a page-map block, shaped like the real section. */
function SectionSkeleton({ id }: { id: string }) {
  const bar = "rounded bg-[var(--border)]";
  if (id === "hero")
    return (
      <span className="mt-1.5 block space-y-1" aria-hidden>
        <span className={`${bar} block h-2 w-3/4`} />
        <span className={`${bar} block h-1.5 w-1/2 opacity-70`} />
        <span className="mt-1 block h-3.5 w-14 rounded-full bg-[var(--primary)]" />
      </span>
    );
  if (id === "brands")
    return (
      <span className="mt-1.5 flex gap-1" aria-hidden>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <span key={i} className="h-4 flex-1 rounded bg-white ring-1 ring-[var(--border)]" />
        ))}
      </span>
    );
  if (id === "categories" || id === "trust")
    return (
      <span className="mt-1.5 flex gap-1" aria-hidden>
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={`${bar} h-5 flex-1 opacity-80`} />
        ))}
      </span>
    );
  if (id === "faq")
    return (
      <span className="mt-1.5 block space-y-1" aria-hidden>
        {[0, 1, 2].map((i) => (
          <span key={i} className={`${bar} block h-2 w-full opacity-70`} />
        ))}
      </span>
    );
  if (id === "newsletter")
    return (
      <span className="mt-1.5 flex gap-1" aria-hidden>
        <span className={`${bar} h-3.5 flex-1 opacity-70`} />
        <span className="h-3.5 w-12 rounded-full bg-[var(--primary)]" />
      </span>
    );
  return (
    <span className="mt-1.5 grid grid-cols-4 gap-1" aria-hidden>
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className="block">
          <span className={`${bar} block h-6 w-full opacity-80`} />
          <span className={`${bar} mt-0.5 block h-1 w-4/5 opacity-60`} />
          <span className="mt-0.5 block h-1 w-1/2 rounded bg-[var(--primary)] opacity-80" />
        </span>
      ))}
    </span>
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
  const [device, setDevice] = useState<"phone" | "desktop">("phone");
  const [selected, setSelected] = useState<string>("announcement");
  const [editing, setEditing] = useState<string | null>(null);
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
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const initial = useRef<string>("");
  const current = JSON.stringify({ announcement, promos, sections, hero, newsletter, dealsTitle });
  if (!initial.current) initial.current = current;
  const dirty = current !== initial.current;

  const patchPromo = (id: string, patch: Partial<PromoBanner>) =>
    setPromos((list) => list.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  const addPromo = (preset: (typeof PREBUILT)[number]) => {
    const id = `promo-${Date.now()}`;
    setPromos((list) => [...list, { ...preset, id, enabled: true, order: list.length }]);
    setSelected(id);
    setEditing(id);
  };

  const move = <T,>(list: T[], index: number, dir: -1 | 1): T[] => {
    const next = [...list];
    const target = index + dir;
    if (target < 0 || target >= next.length) return list;
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  };

  const jumpTo = (key: string) => {
    setSelected(key);
    refs.current[key]?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const save = () => {
    initial.current = current;
    onSave({
      announcement,
      promos: promos.map((p, i) => ({ ...p, order: i })),
      sections: sections.map((s, i) => ({ ...s, order: i })),
      hero,
      newsletter,
      dealsTitle,
    });
  };

  const duplicatePromo = (promo: PromoBanner) => {
    const id = `promo-${Date.now()}`;
    setPromos((list) => {
      const at = list.findIndex((p) => p.id === promo.id);
      const next = [...list];
      next.splice(at + 1, 0, { ...promo, id, title: `${promo.title} (copy)` });
      return next;
    });
    setSelected(id);
  };

  const resetDefaults = async () => {
    const ok = await confirmDialog({
      title: t("Reset page to defaults?"),
      message: t("Announcement, banners, section order and page text go back to the automatic defaults. Press Save after to publish."),
      confirmLabel: t("Reset"),
      variant: "danger",
    });
    if (!ok) return;
    setAnnouncement({ enabled: true, mode: "auto", text: "", link: "", style: "primary" });
    setPromos([]);
    setSections(SECTION_DEFS.map((d) => ({ id: d.id, enabled: true })));
    setHero({ title: "", subtitle: "", ctaText: "", ctaLink: "" });
    setNewsletter({ enabled: true, title: "", text: "" });
    setDealsTitle("");
  };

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

  const ring = (key: string) =>
    selected === key
      ? "outline-2 outline-[var(--primary)] outline-offset-1"
      : "outline-1 outline-transparent hover:outline-[var(--border)]";

  const choiceBtn = (active: boolean) =>
    `rounded-full border px-3.5 py-2 text-xs font-semibold transition ${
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
                  onClick={() => setAnnouncement({ ...announcement, enabled: true })}>{t("Show")}</button>
                <button type="button" className={choiceBtn(!announcement.enabled)}
                  onClick={() => setAnnouncement({ ...announcement, enabled: false })}>{t("Hide")}</button>
                <span className="mx-1 h-5 w-px bg-[var(--border)]" />
                <button type="button" className={choiceBtn(announcement.mode === "auto")}
                  onClick={() => setAnnouncement({ ...announcement, mode: "auto" })}>{t("Automatic text")}</button>
                <button type="button" className={choiceBtn(announcement.mode === "custom")}
                  onClick={() => setAnnouncement({ ...announcement, mode: "custom" })}>{t("My own text")}</button>
                <button type="button" onClick={() => setEditing("announcement")}
                  className="ml-auto flex items-center gap-1.5 rounded-full bg-[var(--primary)] px-4 py-2 text-xs font-bold text-white">
                  <Pencil size={13} /> {t("Edit")}
                </button>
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
                  <div>
                    <SettingsInput label="Title" value={promo.title} maxLength={48}
                      onChange={(e) => patchPromo(promo.id, { title: e.target.value })} />
                    <p className="mt-1 text-[11px] text-[var(--text-muted)]">{promo.title.length}/48 — {t("short titles look best")}</p>
                  </div>
                  <div>
                    <SettingsInput label="Subtitle" value={promo.subtitle} maxLength={90}
                      onChange={(e) => patchPromo(promo.id, { subtitle: e.target.value })} />
                    <p className="mt-1 text-[11px] text-[var(--text-muted)]">{promo.subtitle.length}/90</p>
                  </div>
                  <SettingsInput label="Button text" value={promo.ctaText} maxLength={20}
                    onChange={(e) => patchPromo(promo.id, { ctaText: e.target.value })} />
                  <div>
                    <SettingsInput label="Button link" value={promo.ctaLink} placeholder="/shop"
                      onChange={(e) => patchPromo(promo.id, { ctaLink: e.target.value })} />
                    <span className="mt-1.5 flex flex-wrap gap-1.5">
                      {LINK_SUGGESTIONS.map((link) => (
                        <button key={link.value} type="button"
                          onClick={() => patchPromo(promo.id, { ctaLink: link.value })}
                          className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${promo.ctaLink === link.value ? "border-[var(--primary)] text-[var(--primary)]" : "border-[var(--border)] text-[var(--text-soft)]"}`}>
                          {t(link.label)}
                        </button>
                      ))}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className={choiceBtn(promo.enabled)}
                    onClick={() => patchPromo(promo.id, { enabled: !promo.enabled })}>
                    {promo.enabled ? <Eye size={13} className="mr-1 inline" /> : <EyeOff size={13} className="mr-1 inline" />}
                    {promo.enabled ? t("Showing on store") : t("Hidden")}
                  </button>
                  <button type="button" onClick={() => setEditing(promo.id)}
                    className="flex items-center gap-1.5 rounded-full bg-[var(--primary)] px-4 py-2 text-xs font-bold text-white">
                    <Pencil size={13} /> {t("Edit")}
                  </button>
                  <span className="ml-auto flex gap-1.5">
                    <button type="button" aria-label={t("Move up")} onClick={() => setPromos(move(promos, index, -1))}
                      className="rounded-lg border border-[var(--border)] p-2.5 text-[var(--text-soft)]"><ArrowUp size={15} /></button>
                    <button type="button" aria-label={t("Move down")} onClick={() => setPromos(move(promos, index, 1))}
                      className="rounded-lg border border-[var(--border)] p-2.5 text-[var(--text-soft)]"><ArrowDown size={15} /></button>
                    <button type="button" aria-label={t("Duplicate banner")} onClick={() => duplicatePromo(promo)}
                      className="rounded-lg border border-[var(--border)] p-2.5 text-[var(--text-soft)]"><Copy size={15} /></button>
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
          description="This is the home page from top to bottom. Drag a section, or use the arrows; the page map updates instantly."
        >
          <ul className="space-y-2">
            {sections.map((section, index) => {
              const def = SECTION_DEFS.find((d) => d.id === section.id);
              return (
                <li key={section.id} ref={(el) => { refs.current[`section-${section.id}`] = el; }}
                  draggable
                  onDragStart={() => setDragIndex(index)}
                  onDragEnd={() => setDragIndex(null)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (dragIndex === null || dragIndex === index) return;
                    const next = [...sections];
                    const [moved] = next.splice(dragIndex, 1);
                    next.splice(index, 0, moved);
                    setDragIndex(index);
                    setSections(next);
                  }}
                  className={`flex items-center gap-3 rounded-xl border px-4 py-3 transition ${selected === `section-${section.id}` ? "border-[var(--primary)]" : "border-[var(--border)]"} ${section.enabled ? "" : "opacity-55"} ${dragIndex === index ? "scale-[1.01] shadow-lg" : ""}`}>
                  <GripVertical size={16} className="shrink-0 cursor-grab text-[var(--text-muted)]" aria-hidden />
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface)] text-xs font-bold text-[var(--text-soft)]">
                    {index + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-[var(--text)]">{t(def?.name || section.id)}</span>
                    <span className="block truncate text-xs text-[var(--text-muted)]">{t(def?.desc || "")}</span>
                  </span>
                  <button type="button" onClick={() => setEditing(`section-${section.id}`)}
                    className="flex shrink-0 items-center gap-1.5 rounded-full bg-[var(--primary)] px-3.5 py-2 text-xs font-bold text-white">
                    <Pencil size={13} /> {t("Edit")}
                  </button>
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
        </SettingsCard>

        <div className="sticky bottom-4 z-10 flex flex-wrap items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--background)] p-4 shadow-xl">
          <span className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]" aria-live="polite">
            <span className={`h-2.5 w-2.5 rounded-full ${dirty ? "bg-amber-500" : "bg-emerald-500"}`} />
            {dirty ? t("Unsaved changes — not on the store yet") : t("All changes saved")}
          </span>
          <span className="ml-auto flex flex-wrap gap-2">
            <button type="button" onClick={resetDefaults}
              className="flex items-center gap-1.5 rounded-full border border-[var(--border)] px-4 py-2 text-xs font-semibold text-[var(--text-soft)] hover:border-red-400 hover:text-red-500">
              <RotateCcw size={13} /> {t("Reset to defaults")}
            </button>
            <button type="button" disabled={!dirty || saving} onClick={save}
              className="rounded-full bg-[var(--primary)] px-5 py-2 text-xs font-bold text-white disabled:opacity-50">
              {saving ? t("Saving...") : t("Save and publish")}
            </button>
          </span>
        </div>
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
                  <button key={block.key} type="button" onClick={() => { setSelected("announcement"); setEditing("announcement"); }}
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
                      {announcement.mode === "custom" && announcement.text ? announcement.text : t("Cash on Delivery available")}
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
                  <button key={block.key} type="button" onClick={() => { setSelected(block.key); setEditing(block.key); }}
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
                <button key={block.key} type="button" onClick={() => { setSelected(block.key); setEditing(block.key); }}
                  className={`block w-full rounded-lg bg-[var(--background)] px-2.5 text-left ${ring(block.key)} ${tall ? "py-5" : "py-2.5"} ${block.enabled ? "" : "opacity-40"}`}>
                  <span className={`block font-bold text-[var(--text)] ${tall ? "text-xs" : "text-[11px]"} ${block.enabled ? "" : "line-through"}`}>
                    {block.id === "hero" && hero.title ? hero.title : t(def?.name || block.id)}
                  </span>
                  <span className="block truncate text-[9px] text-[var(--text-muted)]">
                    {block.enabled ? t(def?.desc || "") : t("Hidden — customers do not see this")}
                  </span>
                  {block.enabled && <SectionSkeleton id={block.id} />}
                </button>
              );
            })}
          </div>
          <p className="mt-3 text-center text-[11px] text-[var(--text-muted)]">
            {t("Changes show here instantly. Press Save to publish.")}
          </p>
        </div>
      </aside>
      {editing && (
        <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={t("Edit")}>
          <button type="button" aria-label={t("Close editor")} onClick={() => setEditing(null)}
            className="absolute inset-0 h-full w-full bg-black/50" />
          <div className="absolute inset-y-0 right-0 flex w-full max-w-md flex-col bg-[var(--background)] shadow-2xl">
            <div className="flex items-center gap-3 border-b border-[var(--border)] px-5 py-4">
              <h3 className="flex-1 text-base font-bold text-[var(--text)]">
                {editing === "announcement"
                  ? t("Edit announcement bar")
                  : editing.startsWith("section-")
                    ? `${t("Edit")} · ${t(SECTION_DEFS.find((d) => `section-${d.id}` === editing)?.name || "")}`
                    : t("Edit promo banner")}
              </h3>
              <button type="button" aria-label={t("Close editor")} onClick={() => setEditing(null)}
                className="rounded-lg border border-[var(--border)] p-2 text-[var(--text-soft)]"><X size={16} /></button>
            </div>
            <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
              {editing === "announcement" && (
                <>
                  <div className="rounded-lg px-3 py-2.5 text-center text-sm font-bold"
                    style={announcement.style === "dark" ? { background: "#17171f", color: "#fff" }
                      : announcement.style === "soft" ? { background: "var(--primary-soft, var(--surface))", color: "var(--text)" }
                      : { background: "var(--primary)", color: "#fff" }}>
                    {announcement.mode === "custom" && announcement.text ? announcement.text : t("Cash on Delivery available")}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={choiceBtn(announcement.enabled)}
                      onClick={() => setAnnouncement({ ...announcement, enabled: true })}>{t("Show")}</button>
                    <button type="button" className={choiceBtn(!announcement.enabled)}
                      onClick={() => setAnnouncement({ ...announcement, enabled: false })}>{t("Hide")}</button>
                    <button type="button" className={choiceBtn(announcement.mode === "auto")}
                      onClick={() => setAnnouncement({ ...announcement, mode: "auto" })}>{t("Automatic text")}</button>
                    <button type="button" className={choiceBtn(announcement.mode === "custom")}
                      onClick={() => setAnnouncement({ ...announcement, mode: "custom" })}>{t("My own text")}</button>
                  </div>
                  {announcement.mode === "custom" && (
                    <>
                      <SettingsInput label="Announcement text" value={announcement.text}
                        placeholder="e.g. Eid Sale — up to 40% off"
                        onChange={(e) => setAnnouncement({ ...announcement, text: e.target.value })} />
                      <SettingsInput label="Link when clicked (optional)" value={announcement.link} placeholder="/shop"
                        onChange={(e) => setAnnouncement({ ...announcement, link: e.target.value })} />
                    </>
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
                          style={{ background: opt.bg, color: opt.fg }}>{t(opt.label)}</button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {promos.filter((p) => p.id === editing).map((promo) => (
                <div key={promo.id} className="space-y-5">
                  <PromoPreview promo={promo} />
                  <SettingsInput label="Title" value={promo.title} maxLength={48}
                    onChange={(e) => patchPromo(promo.id, { title: e.target.value })} />
                  <SettingsInput label="Subtitle" value={promo.subtitle} maxLength={90}
                    onChange={(e) => patchPromo(promo.id, { subtitle: e.target.value })} />
                  <SettingsInput label="Button text" value={promo.ctaText} maxLength={20}
                    onChange={(e) => patchPromo(promo.id, { ctaText: e.target.value })} />
                  <div>
                    <SettingsInput label="Button link" value={promo.ctaLink} placeholder="/shop"
                      onChange={(e) => patchPromo(promo.id, { ctaLink: e.target.value })} />
                    <span className="mt-1.5 flex flex-wrap gap-1.5">
                      {LINK_SUGGESTIONS.map((link) => (
                        <button key={link.value} type="button" onClick={() => patchPromo(promo.id, { ctaLink: link.value })}
                          className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${promo.ctaLink === link.value ? "border-[var(--primary)] text-[var(--primary)]" : "border-[var(--border)] text-[var(--text-soft)]"}`}>
                          {t(link.label)}
                        </button>
                      ))}
                    </span>
                  </div>
                  <div>
                    <p className="mb-2 text-xs font-semibold text-[var(--text-soft)]">{t("Banner design")}</p>
                    <div className="grid grid-cols-3 gap-2">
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
                          onClick={() => patchPromo(promo.id, { placement: pl.value })}>{t(pl.label)}</button>
                      ))}
                    </div>
                  </div>
                  <button type="button" className={choiceBtn(promo.enabled)}
                    onClick={() => patchPromo(promo.id, { enabled: !promo.enabled })}>
                    {promo.enabled ? t("Showing on store") : t("Hidden")}
                  </button>
                </div>
              ))}

              {sections.filter((s) => `section-${s.id}` === editing).map((section) => {
                const index = sections.findIndex((s) => s.id === section.id);
                const def = SECTION_DEFS.find((d) => d.id === section.id);
                return (
                  <div key={section.id} className="space-y-5">
                    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3">
                      <p className="text-sm font-bold text-[var(--text)]">{t(def?.name || section.id)}</p>
                      <p className="text-xs text-[var(--text-muted)]">{t(def?.desc || "")}</p>
                      {section.enabled && <SectionSkeleton id={section.id} />}
                    </div>
                    <label className="flex items-center justify-between gap-3 text-sm font-medium text-[var(--text)]">
                      {t("Show this section")}
                      <SettingsToggle label={section.id} enabled={section.enabled}
                        onChange={(enabled) => setSections(sections.map((s) => (s.id === section.id ? { ...s, enabled } : s)))} />
                    </label>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setSections(move(sections, index, -1))}
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-full border border-[var(--border)] px-4 py-2.5 text-xs font-semibold text-[var(--text-soft)]">
                        <ArrowUp size={14} /> {t("Move up")}
                      </button>
                      <button type="button" onClick={() => setSections(move(sections, index, 1))}
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-full border border-[var(--border)] px-4 py-2.5 text-xs font-semibold text-[var(--text-soft)]">
                        <ArrowDown size={14} /> {t("Move down")}
                      </button>
                    </div>
                    {section.id === "hero" && (
                      <>
                        <SettingsInput label="Hero headline" value={hero.title}
                          placeholder="Fresh stock, fair prices, delivered to your home"
                          onChange={(e) => setHero({ ...hero, title: e.target.value })} />
                        <SettingsInput label="Hero subtitle" value={hero.subtitle}
                          onChange={(e) => setHero({ ...hero, subtitle: e.target.value })} />
                        <SettingsInput label="Hero button text" value={hero.ctaText} placeholder="Shop now"
                          onChange={(e) => setHero({ ...hero, ctaText: e.target.value })} />
                        <SettingsInput label="Hero button link" value={hero.ctaLink} placeholder="/shop"
                          onChange={(e) => setHero({ ...hero, ctaLink: e.target.value })} />
                        <p className="text-[11px] text-[var(--text-muted)]">{t("Leave empty to keep the automatic text.")}</p>
                      </>
                    )}
                    {section.id === "deals" && (
                      <SettingsInput label="Deals banner title" value={dealsTitle} placeholder="Deals of the day"
                        onChange={(e) => setDealsTitle(e.target.value)} />
                    )}
                    {section.id === "newsletter" && (
                      <>
                        <SettingsInput label="Newsletter title" value={newsletter.title}
                          onChange={(e) => setNewsletter({ ...newsletter, title: e.target.value })} />
                        <SettingsInput label="Newsletter text" value={newsletter.text}
                          onChange={(e) => setNewsletter({ ...newsletter, text: e.target.value })} />
                      </>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="flex items-center gap-3 border-t border-[var(--border)] px-5 py-4">
              <span className="flex items-center gap-2 text-xs font-semibold text-[var(--text)]">
                <span className={`h-2.5 w-2.5 rounded-full ${dirty ? "bg-amber-500" : "bg-emerald-500"}`} />
                {dirty ? t("Unsaved changes") : t("All changes saved")}
              </span>
              <button type="button" onClick={() => setEditing(null)}
                className="ml-auto rounded-full bg-[var(--primary)] px-6 py-2.5 text-sm font-bold text-white">
                {t("Done")}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
