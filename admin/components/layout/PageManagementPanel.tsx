"use client";

// Settings → Page Management — simple inline editor.
// The home page is shown top-to-bottom as blocks. Every block has
// one clear Edit button; clicking it opens the editor right under
// that block (no side panel, nothing hidden). Change the words,
// watch the block update, then press Save and publish at the bottom.
// Header/Footer fields edit the same store-profile settings as
// Settings → General (one source, no duplicate storage).

import { useMemo, useRef, useState } from "react";
import {
  ArrowDown, ArrowUp, ChevronDown, Copy, Eye, EyeOff, ImagePlus,
  Megaphone, Monitor, Pencil, Plus, RotateCcw, Smartphone, Trash2,
} from "lucide-react";
import { confirmDialog } from "@/components/ui/ConfirmDialog";
import MediaPickerModal from "@/components/models/MediaPickerModal";
import { useLanguage } from "@/services/i18n";
import { SettingsCard, SettingsInput, SettingsToggle } from "./SettingsControls";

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

/** Store-profile fields (Settings → General) edited from the
 *  Header/Footer blocks — same source, saved together. */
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

const TEMPLATES = [
  { id: "gradient", name: "Colourful" },
  { id: "dark", name: "Dark" },
  { id: "soft", name: "Light tint" },
  { id: "outline", name: "Outline" },
  { id: "split", name: "Plain" },
];

const PLACEMENTS = [
  { label: "Top of home page", value: "home-top" },
  { label: "Below the big hero", value: "below-hero" },
  { label: "Above Top Brands", value: "above-brands" },
  { label: "Above the footer", value: "above-footer" },
];

const SECTION_DEFS = [
  { id: "hero", name: "Hero — big opening banner", desc: "Headline and Shop button at the top" },
  { id: "categories", name: "Shop by category", desc: "Category tiles customers tap to browse" },
  { id: "deals", name: "Deals of the day", desc: "Discounted products with the deals banner" },
  { id: "arrivals", name: "New arrivals", desc: "Newest products added to the store" },
  { id: "bestsellers", name: "Best sellers", desc: "Featured products row" },
  { id: "finder", name: "Product finder", desc: "Help-me-choose product picker" },
  { id: "brands", name: "Top Brands", desc: "Brand logos — clicking one filters the shop" },
  { id: "trust", name: "Trust row", desc: "Delivery, Cash on Delivery and returns promises" },
  { id: "faq", name: "FAQ", desc: "Common questions" },
  { id: "newsletter", name: "Newsletter", desc: "Email signup band" },
];

const PREBUILT: Omit<PromoBanner, "id" | "order" | "enabled">[] = [
  { template: "gradient", title: "Sale is live", subtitle: "Up to 30% off selected products", ctaText: "Shop now", ctaLink: "/shop", placement: "below-hero" },
  { template: "dark", title: "New collection arrived", subtitle: "Fresh stock just landed", ctaText: "Explore", ctaLink: "/shop?sort=newest", placement: "home-top" },
  { template: "soft", title: "Free delivery week", subtitle: "On all orders this week", ctaText: "Order now", ctaLink: "/shop", placement: "above-brands" },
  { template: "split", title: "Cash on Delivery", subtitle: "Pay at your doorstep", ctaText: "Shop deals", ctaLink: "/shop", placement: "above-footer" },
];

const LINK_SUGGESTIONS = [
  { label: "Shop all products", value: "/shop" },
  { label: "Newest products", value: "/shop?sort=newest" },
  { label: "Deals", value: "/shop?sort=discount" },
  { label: "Categories", value: "/categories" },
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
        borderRadius: 12, padding: compact ? "10px 14px" : "18px 20px",
        display: "flex", flexWrap: "wrap", alignItems: "center",
        gap: 10, justifyContent: "space-between", ...templateStyle(promo.template),
      }}
    >
      <div className="min-w-0">
        <p className={`truncate font-bold ${compact ? "text-sm" : "text-lg"}`}>{promo.title || "Banner title"}</p>
        <p className={`truncate opacity-80 ${compact ? "text-xs" : "text-sm"}`}>{promo.subtitle || "Banner subtitle"}</p>
      </div>
      {promo.ctaText ? (
        <span className="shrink-0 rounded-full bg-white px-4 py-2 text-xs font-bold text-black">{promo.ctaText}</span>
      ) : null}
    </div>
  );
}

export default function PageManagementPanel({
  data,
  general,
  saving,
  onSave,
}: {
  data?: PageManagementData;
  general?: StoreProfileData;
  saving: boolean;
  /** Saves page layout + any changed store-profile fields together. */
  onSave: (value: PageManagementData, profilePatch: StoreProfileData) => void;
}) {
  const { t } = useLanguage();
  const [device, setDevice] = useState<"phone" | "desktop">("desktop");
  const [editing, setEditing] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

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
  const [profile, setProfile] = useState<Required<StoreProfileData>>({
    storeName: general?.storeName || "",
    storeTagline: general?.storeTagline || "",
    logo: general?.logo || "",
    footerText: general?.footerText || "",
    storeEmail: general?.storeEmail || "",
    phone: general?.phone || "",
    whatsapp: general?.whatsapp || "",
    workingHours: general?.workingHours || "",
    socialFacebook: general?.socialFacebook || "",
    socialInstagram: general?.socialInstagram || "",
    socialTiktok: general?.socialTiktok || "",
  });

  const initial = useRef<string>("");
  const current = JSON.stringify({ announcement, promos, sections, hero, newsletter, dealsTitle, profile });
  if (!initial.current) initial.current = current;
  const dirty = current !== initial.current;
  const initialProfile = useRef(profile);

  const patchPromo = (id: string, patch: Partial<PromoBanner>) =>
    setPromos((list) => list.map((p) => (p.id === id ? { ...p, ...patch } : p)));

  const addPromo = (preset: (typeof PREBUILT)[number]) => {
    const id = `promo-${Date.now()}`;
    setPromos((list) => [...list, { ...preset, id, enabled: true, order: list.length }]);
    setEditing(id);
  };

  const move = <T,>(list: T[], index: number, dir: -1 | 1): T[] => {
    const next = [...list];
    const target = index + dir;
    if (target < 0 || target >= next.length) return list;
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  };

  const toggleEdit = (key: string) => setEditing((cur) => (cur === key ? null : key));

  const save = () => {
    const profilePatch: StoreProfileData = {};
    (Object.keys(profile) as (keyof StoreProfileData)[]).forEach((key) => {
      if (profile[key] !== initialProfile.current[key]) profilePatch[key] = profile[key];
    });
    initial.current = current;
    initialProfile.current = profile;
    onSave(
      {
        announcement,
        promos: promos.map((p, i) => ({ ...p, order: i })),
        sections: sections.map((s, i) => ({ ...s, order: i })),
        hero,
        newsletter,
        dealsTitle,
      },
      profilePatch,
    );
  };

  const resetDefaults = async () => {
    const ok = await confirmDialog({
      title: t("Reset page to defaults?"),
      message: t("Announcement, banners, section order and page text go back to the automatic defaults. Store name, logo and contact details stay as they are. Press Save after to publish."),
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
    setEditing(null);
  };

  const blocks = useMemo(() => {
    type Block =
      | { kind: "announcement"; key: string }
      | { kind: "header"; key: string }
      | { kind: "promo"; key: string; promo: PromoBanner }
      | { kind: "section"; key: string; id: string; enabled: boolean }
      | { kind: "footer"; key: string };
    const list: Block[] = [{ kind: "announcement", key: "announcement" }, { kind: "header", key: "header" }];
    const at = (placement: string) =>
      promos.filter((p) => p.placement === placement)
        .forEach((promo) => list.push({ kind: "promo", key: promo.id, promo }));
    at("home-top");
    for (const section of sections) {
      if (section.id === "brands") at("above-brands");
      list.push({ kind: "section", key: `section-${section.id}`, id: section.id, enabled: section.enabled });
      if (section.id === "hero") at("below-hero");
    }
    at("above-footer");
    list.push({ kind: "footer", key: "footer" });
    return list;
  }, [promos, sections]);

  const choiceBtn = (active: boolean) =>
    `rounded-full border px-4 py-2.5 text-sm font-semibold transition ${
      active
        ? "border-[var(--primary)] bg-[var(--primary)] text-white"
        : "border-[var(--border)] text-[var(--text-soft)] hover:border-[var(--primary)]"
    }`;

  const editButton = (key: string) => (
    <button
      type="button"
      onClick={() => toggleEdit(key)}
      aria-expanded={editing === key}
      className={`flex shrink-0 items-center gap-1.5 rounded-full px-5 py-2.5 text-sm font-bold transition ${
        editing === key
          ? "bg-[var(--surface)] text-[var(--text)] ring-1 ring-[var(--border)]"
          : "bg-[var(--primary)] text-white"
      }`}
    >
      {editing === key ? <ChevronDown size={15} /> : <Pencil size={15} />}
      {editing === key ? t("Close") : t("Edit")}
    </button>
  );

  const editorShell = (title: string, changes: string, children: React.ReactNode) => (
    <div className="rounded-b-2xl border border-t-0 border-[var(--primary)] bg-[var(--background)] px-5 py-5">
      <p className="text-base font-bold text-[var(--text)]">{title}</p>
      <p className="mb-5 mt-0.5 text-sm text-[var(--text-muted)]">{changes}</p>
      <div className="space-y-5">{children}</div>
      <button
        type="button"
        onClick={() => setEditing(null)}
        className="mt-6 rounded-full bg-[var(--primary)] px-6 py-2.5 text-sm font-bold text-white"
      >
        {t("Done — looks good")}
      </button>
      <span className="ml-3 text-xs text-[var(--text-muted)]">
        {t("Then press Save and publish at the bottom.")}
      </span>
    </div>
  );

  const fieldNote = (text: string) => (
    <p className="mt-1.5 text-xs text-[var(--text-muted)]">{text}</p>
  );

  const announcementText =
    announcement.mode === "custom" && announcement.text
      ? announcement.text
      : t("Cash on Delivery available");

  return (
    <div className="space-y-6">
      <SettingsCard
        title="Your home page — click Edit on anything"
        description="This is your home page from top to bottom, exactly as customers see it. Click Edit on any block, change the words right there, then press Save and publish at the bottom."
      >
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <span className="flex items-center gap-2 rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold text-[var(--text)]">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--primary)] text-xs font-bold text-white">1</span>
            {t("Click Edit")}
          </span>
          <span className="flex items-center gap-2 rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold text-[var(--text)]">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--primary)] text-xs font-bold text-white">2</span>
            {t("Change the words")}
          </span>
          <span className="flex items-center gap-2 rounded-full bg-[var(--surface)] px-4 py-2 text-sm font-semibold text-[var(--text)]">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--primary)] text-xs font-bold text-white">3</span>
            {t("Save and publish")}
          </span>
          <span className="ml-auto flex rounded-full border border-[var(--border)] p-0.5">
            <button type="button" aria-label={t("Phone view")} onClick={() => setDevice("phone")}
              className={`rounded-full p-2 ${device === "phone" ? "bg-[var(--primary)] text-white" : "text-[var(--text-soft)]"}`}>
              <Smartphone size={15} />
            </button>
            <button type="button" aria-label={t("Desktop view")} onClick={() => setDevice("desktop")}
              className={`rounded-full p-2 ${device === "desktop" ? "bg-[var(--primary)] text-white" : "text-[var(--text-soft)]"}`}>
              <Monitor size={15} />
            </button>
          </span>
        </div>

        <div className={`mx-auto space-y-3 transition-all ${device === "phone" ? "max-w-[420px]" : "max-w-full"}`}>
          {blocks.map((block) => {
            const open = editing === block.key;
            const frame = `rounded-2xl border bg-[var(--surface)] px-4 py-3.5 ${open ? "rounded-b-none border-[var(--primary)]" : "border-[var(--border)]"}`;

            if (block.kind === "announcement") {
              return (
                <div key={block.key}>
                  <div className={frame}>
                    <div className="flex items-center gap-3">
                      <div
                        className={`flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2.5 text-sm font-bold ${announcement.enabled ? "" : "opacity-40 line-through"}`}
                        style={
                          announcement.style === "dark"
                            ? { background: "#17171f", color: "#fff" }
                            : announcement.style === "soft"
                              ? { background: "var(--primary-soft, var(--background))", color: "var(--text)" }
                              : { background: "var(--primary)", color: "#fff" }
                        }
                      >
                        <Megaphone size={14} />
                        <span className="truncate">{announcementText}</span>
                      </div>
                      {editButton(block.key)}
                    </div>
                    <p className="mt-2 text-xs text-[var(--text-muted)]">
                      {t("Announcement bar — the thin strip at the very top of the store.")}
                    </p>
                  </div>
                  {open && editorShell(
                    t("Edit announcement bar"),
                    t("This changes the thin strip at the very top of every page."),
                    <>
                      <div>
                        <p className="mb-2 text-sm font-semibold text-[var(--text)]">{t("Show this bar?")}</p>
                        <div className="flex flex-wrap gap-2">
                          <button type="button" className={choiceBtn(announcement.enabled)}
                            onClick={() => setAnnouncement({ ...announcement, enabled: true })}>{t("Yes, show it")}</button>
                          <button type="button" className={choiceBtn(!announcement.enabled)}
                            onClick={() => setAnnouncement({ ...announcement, enabled: false })}>{t("No, hide it")}</button>
                        </div>
                      </div>
                      <div>
                        <p className="mb-2 text-sm font-semibold text-[var(--text)]">{t("What should it say?")}</p>
                        <div className="flex flex-wrap gap-2">
                          <button type="button" className={choiceBtn(announcement.mode === "auto")}
                            onClick={() => setAnnouncement({ ...announcement, mode: "auto" })}>{t("Automatic (free delivery + COD)")}</button>
                          <button type="button" className={choiceBtn(announcement.mode === "custom")}
                            onClick={() => setAnnouncement({ ...announcement, mode: "custom" })}>{t("My own words")}</button>
                        </div>
                      </div>
                      {announcement.mode === "custom" && (
                        <div className="grid gap-4 md:grid-cols-2">
                          <div>
                            <SettingsInput label="Bar text" value={announcement.text} maxLength={160}
                              placeholder="e.g. Eid Sale — up to 40% off"
                              onChange={(e) => setAnnouncement({ ...announcement, text: e.target.value })} />
                            {fieldNote(t("Shown in the bar above, exactly as typed."))}
                          </div>
                          <div>
                            <SettingsInput label="Open this page when clicked (optional)" value={announcement.link} placeholder="/shop"
                              onChange={(e) => setAnnouncement({ ...announcement, link: e.target.value })} />
                            {fieldNote(t("Leave empty if clicking should do nothing."))}
                          </div>
                        </div>
                      )}
                      <div>
                        <p className="mb-2 text-sm font-semibold text-[var(--text)]">{t("Bar colour")}</p>
                        <div className="flex flex-wrap gap-2">
                          {[
                            { value: "primary", label: "Store colour", bg: "var(--primary)", fg: "#fff" },
                            { value: "dark", label: "Dark", bg: "#17171f", fg: "#fff" },
                            { value: "soft", label: "Light tint", bg: "var(--primary-soft, var(--surface))", fg: "var(--text)" },
                          ].map((opt) => (
                            <button key={opt.value} type="button" onClick={() => setAnnouncement({ ...announcement, style: opt.value })}
                              className={`rounded-full px-5 py-2.5 text-sm font-bold ${announcement.style === opt.value ? "ring-2 ring-[var(--primary)] ring-offset-2 ring-offset-[var(--background)]" : ""}`}
                              style={{ background: opt.bg, color: opt.fg }}>
                              {t(opt.label)}
                            </button>
                          ))}
                        </div>
                      </div>
                    </>,
                  )}
                </div>
              );
            }

            if (block.kind === "header") {
              return (
                <div key={block.key}>
                  <div className={frame}>
                    <div className="flex items-center gap-3">
                      <div className="flex min-w-0 flex-1 items-center gap-3 rounded-lg bg-[var(--background)] px-4 py-3">
                        {profile.logo ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={profile.logo} alt="" className="h-9 w-auto max-w-[120px] object-contain" />
                        ) : (
                          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--primary)] text-base font-bold text-white">
                            {(profile.storeName || "S").charAt(0).toUpperCase()}
                          </span>
                        )}
                        <span className="min-w-0">
                          <span className="block truncate text-base font-bold text-[var(--text)]">
                            {profile.storeName || t("Your store name")}
                          </span>
                          {profile.storeTagline && (
                            <span className="block truncate text-xs text-[var(--text-muted)]">{profile.storeTagline}</span>
                          )}
                        </span>
                        <span className="ml-auto shrink-0 text-xs font-medium text-[var(--text-muted)]">{t("Search · Cart")}</span>
                      </div>
                      {editButton(block.key)}
                    </div>
                    <p className="mt-2 text-xs text-[var(--text-muted)]">
                      {t("Header — your store name and logo at the top of every page.")}
                    </p>
                  </div>
                  {open && editorShell(
                    t("Edit header"),
                    t("This changes the store name, logo and tagline shown at the top of every page. Same settings as Settings → General."),
                    <>
                      <div className="grid gap-4 md:grid-cols-2">
                        <div>
                          <SettingsInput label="Store name" value={profile.storeName} maxLength={80}
                            placeholder="e.g. Ahsan Mart"
                            onChange={(e) => setProfile({ ...profile, storeName: e.target.value })} />
                          {fieldNote(t("Shown in the header, footer and browser title."))}
                        </div>
                        <div>
                          <SettingsInput label="Tagline (short line under the name)" value={profile.storeTagline} maxLength={160}
                            placeholder="e.g. Fresh stock, fair prices"
                            onChange={(e) => setProfile({ ...profile, storeTagline: e.target.value })} />
                          {fieldNote(t("Leave empty to show no tagline."))}
                        </div>
                      </div>
                      <div>
                        <p className="mb-2 text-sm font-semibold text-[var(--text)]">{t("Store logo")}</p>
                        <div className="flex flex-wrap items-center gap-4">
                          {profile.logo ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={profile.logo} alt="" className="h-14 w-auto max-w-[180px] rounded-lg bg-white object-contain p-1 ring-1 ring-[var(--border)]" />
                          ) : (
                            <span className="flex h-14 w-14 items-center justify-center rounded-lg bg-[var(--surface)] text-[var(--text-muted)] ring-1 ring-[var(--border)]">
                              <ImagePlus size={22} />
                            </span>
                          )}
                          <button type="button" onClick={() => setPickerOpen(true)}
                            className="flex items-center gap-2 rounded-full bg-[var(--primary)] px-5 py-2.5 text-sm font-bold text-white">
                            <ImagePlus size={15} /> {profile.logo ? t("Change logo") : t("Choose logo")}
                          </button>
                          {profile.logo && (
                            <button type="button" onClick={() => setProfile({ ...profile, logo: "" })}
                              className="rounded-full border border-[var(--border)] px-5 py-2.5 text-sm font-semibold text-[var(--text-soft)]">
                              {t("Remove logo")}
                            </button>
                          )}
                        </div>
                        {fieldNote(t("Pick from your media library. Without a logo, the store name is shown as text."))}
                      </div>
                    </>,
                  )}
                </div>
              );
            }

            if (block.kind === "promo") {
              const promo = block.promo;
              const index = promos.findIndex((p) => p.id === promo.id);
              return (
                <div key={block.key}>
                  <div className={frame}>
                    <div className="flex items-center gap-3">
                      <div className={`min-w-0 flex-1 ${promo.enabled ? "" : "opacity-40"}`}>
                        <PromoPreview promo={promo} compact />
                      </div>
                      {editButton(block.key)}
                    </div>
                    <p className="mt-2 text-xs text-[var(--text-muted)]">
                      {promo.enabled
                        ? t("Promo banner — shown here on the home page.")
                        : t("Promo banner — hidden, customers do not see it.")}
                    </p>
                  </div>
                  {open && editorShell(
                    t("Edit promo banner"),
                    t("This changes this offer banner on the home page. The preview above updates as you type."),
                    <>
                      <PromoPreview promo={promo} />
                      <div className="grid gap-4 md:grid-cols-2">
                        <div>
                          <SettingsInput label="Big title" value={promo.title} maxLength={48}
                            onChange={(e) => patchPromo(promo.id, { title: e.target.value })} />
                          {fieldNote(t("Short titles look best."))}
                        </div>
                        <div>
                          <SettingsInput label="Small line under the title" value={promo.subtitle} maxLength={90}
                            onChange={(e) => patchPromo(promo.id, { subtitle: e.target.value })} />
                        </div>
                        <div>
                          <SettingsInput label="Button words" value={promo.ctaText} maxLength={20}
                            onChange={(e) => patchPromo(promo.id, { ctaText: e.target.value })} />
                          {fieldNote(t("Leave empty for no button."))}
                        </div>
                        <div>
                          <SettingsInput label="Button opens this page" value={promo.ctaLink} placeholder="/shop"
                            onChange={(e) => patchPromo(promo.id, { ctaLink: e.target.value })} />
                          <span className="mt-2 flex flex-wrap gap-1.5">
                            {LINK_SUGGESTIONS.map((link) => (
                              <button key={link.value} type="button" onClick={() => patchPromo(promo.id, { ctaLink: link.value })}
                                className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${promo.ctaLink === link.value ? "border-[var(--primary)] text-[var(--primary)]" : "border-[var(--border)] text-[var(--text-soft)]"}`}>
                                {t(link.label)}
                              </button>
                            ))}
                          </span>
                        </div>
                      </div>
                      <div>
                        <p className="mb-2 text-sm font-semibold text-[var(--text)]">{t("Banner look")}</p>
                        <div className="flex flex-wrap gap-2">
                          {TEMPLATES.map((tpl) => (
                            <button key={tpl.id} type="button" onClick={() => patchPromo(promo.id, { template: tpl.id })}
                              className={`rounded-full px-5 py-2.5 text-sm font-bold ${promo.template === tpl.id ? "ring-2 ring-[var(--primary)] ring-offset-2 ring-offset-[var(--background)]" : ""}`}
                              style={templateStyle(tpl.id)}>
                              {t(tpl.name)}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <p className="mb-2 text-sm font-semibold text-[var(--text)]">{t("Where on the home page?")}</p>
                        <div className="flex flex-wrap gap-2">
                          {PLACEMENTS.map((pl) => (
                            <button key={pl.value} type="button" className={choiceBtn(promo.placement === pl.value)}
                              onClick={() => patchPromo(promo.id, { placement: pl.value })}>{t(pl.label)}</button>
                          ))}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button type="button" className={choiceBtn(promo.enabled)}
                          onClick={() => patchPromo(promo.id, { enabled: !promo.enabled })}>
                          {promo.enabled ? <Eye size={15} className="mr-1.5 inline" /> : <EyeOff size={15} className="mr-1.5 inline" />}
                          {promo.enabled ? t("Showing on store") : t("Hidden")}
                        </button>
                        <button type="button" aria-label={t("Move up")} onClick={() => setPromos(move(promos, index, -1))}
                          className="rounded-lg border border-[var(--border)] p-3 text-[var(--text-soft)]"><ArrowUp size={16} /></button>
                        <button type="button" aria-label={t("Move down")} onClick={() => setPromos(move(promos, index, 1))}
                          className="rounded-lg border border-[var(--border)] p-3 text-[var(--text-soft)]"><ArrowDown size={16} /></button>
                        <button type="button"
                          onClick={() => {
                            const id = `promo-${Date.now()}`;
                            setPromos((list) => {
                              const next = [...list];
                              next.splice(index + 1, 0, { ...promo, id, title: `${promo.title} (copy)` });
                              return next;
                            });
                            setEditing(id);
                          }}
                          className="flex items-center gap-1.5 rounded-full border border-[var(--border)] px-4 py-2.5 text-sm font-semibold text-[var(--text-soft)]">
                          <Copy size={15} /> {t("Copy banner")}
                        </button>
                        <button type="button"
                          onClick={() => { setPromos(promos.filter((p) => p.id !== promo.id)); setEditing(null); }}
                          className="flex items-center gap-1.5 rounded-full border border-[var(--border)] px-4 py-2.5 text-sm font-semibold text-red-500">
                          <Trash2 size={15} /> {t("Delete banner")}
                        </button>
                      </div>
                    </>,
                  )}
                </div>
              );
            }

            if (block.kind === "footer") {
              const socialCount = [profile.socialFacebook, profile.socialInstagram, profile.socialTiktok].filter(Boolean).length;
              return (
                <div key={block.key}>
                  <div className={frame}>
                    <div className="flex items-center gap-3">
                      <div className="min-w-0 flex-1 rounded-lg bg-[var(--background)] px-4 py-3">
                        <p className="truncate text-base font-bold text-[var(--text)]">{profile.storeName || t("Your store name")}</p>
                        <p className="mt-0.5 line-clamp-2 text-xs text-[var(--text-muted)]">
                          {profile.footerText || t("Quality products, honest prices and delivery you can track — shop with confidence.")}
                        </p>
                        <p className="mt-1.5 truncate text-xs text-[var(--text-muted)]">
                          {[profile.storeEmail, profile.phone, socialCount ? `${socialCount} ${t("social links")}` : ""].filter(Boolean).join(" · ") || t("No contact details yet")}
                        </p>
                      </div>
                      {editButton(block.key)}
                    </div>
                    <p className="mt-2 text-xs text-[var(--text-muted)]">
                      {t("Footer — the bottom of every page: about text, contact details and social links.")}
                    </p>
                  </div>
                  {open && editorShell(
                    t("Edit footer"),
                    t("This changes the bottom of every page. Same contact settings as Settings → General — empty fields simply do not show."),
                    <>
                      <div>
                        <SettingsInput label="About text (under the store name)" value={profile.footerText} maxLength={400}
                          placeholder="Quality products, honest prices and delivery you can track — shop with confidence."
                          onChange={(e) => setProfile({ ...profile, footerText: e.target.value })} />
                        {fieldNote(t("Leave empty to keep the built-in line shown above."))}
                      </div>
                      <div className="grid gap-4 md:grid-cols-2">
                        <SettingsInput label="Contact email" value={profile.storeEmail}
                          onChange={(e) => setProfile({ ...profile, storeEmail: e.target.value })} />
                        <SettingsInput label="Phone number" value={profile.phone}
                          onChange={(e) => setProfile({ ...profile, phone: e.target.value })} />
                        <SettingsInput label="WhatsApp number" value={profile.whatsapp}
                          onChange={(e) => setProfile({ ...profile, whatsapp: e.target.value })} />
                        <div>
                          <SettingsInput label="Working hours" value={profile.workingHours}
                            placeholder="e.g. Mon–Sat, 9am–9pm"
                            onChange={(e) => setProfile({ ...profile, workingHours: e.target.value })} />
                        </div>
                      </div>
                      <div>
                        <p className="mb-2 text-sm font-semibold text-[var(--text)]">{t("Social links")}</p>
                        <div className="grid gap-4 md:grid-cols-3">
                          <SettingsInput label="Facebook link" value={profile.socialFacebook} placeholder="https://facebook.com/…"
                            onChange={(e) => setProfile({ ...profile, socialFacebook: e.target.value })} />
                          <SettingsInput label="Instagram link" value={profile.socialInstagram} placeholder="https://instagram.com/…"
                            onChange={(e) => setProfile({ ...profile, socialInstagram: e.target.value })} />
                          <SettingsInput label="TikTok link" value={profile.socialTiktok} placeholder="https://tiktok.com/…"
                            onChange={(e) => setProfile({ ...profile, socialTiktok: e.target.value })} />
                        </div>
                        {fieldNote(t("Paste the full link. Empty means that icon does not show."))}
                      </div>
                    </>,
                  )}
                </div>
              );
            }

            const def = SECTION_DEFS.find((d) => d.id === block.id);
            const index = sections.findIndex((s) => s.id === block.id);
            return (
              <div key={block.key}>
                <div className={frame}>
                  <div className="flex items-center gap-3">
                    <div className={`min-w-0 flex-1 ${block.enabled ? "" : "opacity-45"}`}>
                      <p className={`truncate text-base font-bold text-[var(--text)] ${block.enabled ? "" : "line-through"}`}>
                        {block.id === "hero" && hero.title ? hero.title : t(def?.name || block.id)}
                      </p>
                      <p className="truncate text-xs text-[var(--text-muted)]">
                        {block.enabled ? t(def?.desc || "") : t("Hidden — customers do not see this section.")}
                      </p>
                    </div>
                    {editButton(block.key)}
                  </div>
                </div>
                {open && editorShell(
                  `${t("Edit")} · ${t(def?.name || block.id)}`,
                  t(def?.desc || ""),
                  <>
                    <label className="flex items-center justify-between gap-3 text-sm font-semibold text-[var(--text)]">
                      {t("Show this section on the home page")}
                      <SettingsToggle label={block.id} enabled={block.enabled}
                        onChange={(enabled) => setSections(sections.map((s) => (s.id === block.id ? { ...s, enabled } : s)))} />
                    </label>
                    <div>
                      <p className="mb-2 text-sm font-semibold text-[var(--text)]">{t("Position on the page")}</p>
                      <div className="flex gap-2">
                        <button type="button" onClick={() => setSections(move(sections, index, -1))}
                          className="flex flex-1 items-center justify-center gap-1.5 rounded-full border border-[var(--border)] px-4 py-2.5 text-sm font-semibold text-[var(--text-soft)]">
                          <ArrowUp size={15} /> {t("Move up")}
                        </button>
                        <button type="button" onClick={() => setSections(move(sections, index, 1))}
                          className="flex flex-1 items-center justify-center gap-1.5 rounded-full border border-[var(--border)] px-4 py-2.5 text-sm font-semibold text-[var(--text-soft)]">
                          <ArrowDown size={15} /> {t("Move down")}
                        </button>
                      </div>
                    </div>
                    {block.id === "hero" && (
                      <div className="grid gap-4 md:grid-cols-2">
                        <div>
                          <SettingsInput label="Big headline" value={hero.title} maxLength={120}
                            placeholder="Fresh stock, fair prices, delivered to your home"
                            onChange={(e) => setHero({ ...hero, title: e.target.value })} />
                          {fieldNote(t("Leave empty to keep the automatic headline."))}
                        </div>
                        <SettingsInput label="Line under the headline" value={hero.subtitle} maxLength={240}
                          onChange={(e) => setHero({ ...hero, subtitle: e.target.value })} />
                        <SettingsInput label="Button words" value={hero.ctaText} maxLength={40} placeholder="Shop now"
                          onChange={(e) => setHero({ ...hero, ctaText: e.target.value })} />
                        <SettingsInput label="Button opens this page" value={hero.ctaLink} placeholder="/shop"
                          onChange={(e) => setHero({ ...hero, ctaLink: e.target.value })} />
                      </div>
                    )}
                    {block.id === "deals" && (
                      <div>
                        <SettingsInput label="Deals banner title" value={dealsTitle} maxLength={80} placeholder="Deals of the day"
                          onChange={(e) => setDealsTitle(e.target.value)} />
                        {fieldNote(t("The discount line under it stays automatic, from your real prices."))}
                      </div>
                    )}
                    {block.id === "newsletter" && (
                      <div className="grid gap-4 md:grid-cols-2">
                        <SettingsInput label="Newsletter title" value={newsletter.title} maxLength={120}
                          onChange={(e) => setNewsletter({ ...newsletter, title: e.target.value })} />
                        <SettingsInput label="Newsletter text" value={newsletter.text} maxLength={240}
                          onChange={(e) => setNewsletter({ ...newsletter, text: e.target.value })} />
                      </div>
                    )}
                  </>,
                )}
              </div>
            );
          })}
        </div>

        <div className="mx-auto mt-5 max-w-full">
          <p className="mb-2 text-sm font-semibold text-[var(--text)]">{t("Add an offer banner")}</p>
          <p className="mb-3 text-xs text-[var(--text-muted)]">
            {t("Pick a ready-made banner — it appears on the page above, then edit its words.")}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {PREBUILT.map((preset) => (
              <button key={preset.title} type="button" onClick={() => addPromo(preset)}
                className="text-left" aria-label={`${t("Add banner")}: ${preset.title}`}>
                <PromoPreview promo={{ ...preset, id: "x", enabled: true, order: 0 }} compact />
                <span className="mt-1.5 flex items-center gap-1 text-xs font-bold text-[var(--primary)]">
                  <Plus size={13} /> {t("Add this banner")}
                </span>
              </button>
            ))}
          </div>
        </div>
      </SettingsCard>

      <div className="sticky bottom-4 z-10 flex flex-wrap items-center gap-3 rounded-2xl border border-[var(--border)] bg-[var(--background)] p-4 shadow-xl">
        <span className="flex items-center gap-2 text-sm font-semibold text-[var(--text)]" aria-live="polite">
          <span className={`h-2.5 w-2.5 rounded-full ${dirty ? "bg-amber-500" : "bg-emerald-500"}`} />
          {dirty ? t("Unsaved changes — not on the store yet") : t("All changes saved")}
        </span>
        <span className="ml-auto flex flex-wrap gap-2">
          <button type="button" onClick={resetDefaults}
            className="flex items-center gap-1.5 rounded-full border border-[var(--border)] px-4 py-2.5 text-sm font-semibold text-[var(--text-soft)] hover:border-red-400 hover:text-red-500">
            <RotateCcw size={14} /> {t("Reset page")}
          </button>
          <button type="button" disabled={!dirty || saving} onClick={save}
            className="rounded-full bg-[var(--primary)] px-6 py-2.5 text-sm font-bold text-white disabled:opacity-50">
            {saving ? t("Saving...") : t("Save and publish")}
          </button>
        </span>
      </div>

      <MediaPickerModal
        isOpen={pickerOpen}
        single
        existing={[]}
        maxTotal={1}
        onClose={() => setPickerOpen(false)}
        onConfirm={(picked) => {
          const url = picked[0]?.url;
          if (url) setProfile((cur) => ({ ...cur, logo: url }));
          setPickerOpen(false);
        }}
      />
    </div>
  );
}
