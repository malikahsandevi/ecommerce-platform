import { createContext, useContext, useEffect, useState } from 'react';
import { apiClient } from './api';
import {
  DEFAULT_PALETTE_ID,
  paletteById,
  paletteByPrimary,
  paletteVars,
  resolvePaletteId,
  sanitizeLastUsed,
  type PaletteDef,
} from './palettes';

// The color math + variable builders live in services/palettes.ts
// (pure, server-safe — the root layout imports them for the SSR
// first paint); they are re-exported here for existing consumers.
export { tint, shade, mix, adminColorVars, paletteVars } from './palettes';

export interface AppearanceSettings {
  theme?: string;
  /** Universal theme mode ('dark' | 'light'): the Setting doc is
   *  the single source of truth for the admin theme across every
   *  browser and device — the device stores are only a cache of
   *  it. Written by the TopBar theme toggle; wins over the legacy
   *  `theme` field whenever both are present. */
  mode?: string;
  compactSidebar?: boolean;
  showBreadcrumbs?: boolean;
  enableAnimations?: boolean;
  /** Legacy per-target theme-color hexes — migration source only:
   *  palette resolution falls back to the palette whose primary
   *  matches adminColor (then storefrontColor). */
  adminColor?: string;
  storefrontColor?: string;
  /** Settings → Appearance → Theme Colors: the ONE kept palette id
   *  (services/palettes.ts) colouring the admin panel AND the
   *  storefront together, plus the last-used palette ids. */
  palette?: string;
  paletteLastUsed?: string[];
}

export const SIDEBAR_PREF_EVENT = 'admin:sidebar-pref';
export const BREADCRUMBS_PREF_EVENT = 'admin:breadcrumbs-pref';

export type DeviceTheme = 'dark' | 'light';

/** The device's cached theme — a mirror of the Setting doc's
 *  universal mode (the doc is the source of truth; this cache is
 *  what paints before the appearance fetch lands, and the fetch
 *  rewrites it from the doc — see fetchAndApplyAppearance). */
export function getDeviceTheme(): DeviceTheme | null {
  try {
    const stored = localStorage.getItem('theme');
    return stored === 'dark' || stored === 'light' ? stored : null;
  } catch {
    return null;
  }
}

/**
 * Writes a theme choice to every store at once — the <html> attribute
 * (what the CSS reads), localStorage (what the pre-paint script reads)
 * and the "theme" cookie (what the server layout renders into the SSR
 * html tag) — so the three can never disagree and the stored theme is
 * always the first paint, on this load and every later one.
 */
export function persistTheme(theme: DeviceTheme): void {
  if (typeof window === 'undefined') return;
  try {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);
    document.cookie = `theme=${theme}; path=/; max-age=31536000; SameSite=Lax`;
    // The palette's color SET depends on the theme (each palette
    // carries a dark set and a light set) — re-apply for the new
    // theme. A running palette PREVIEW wins over the kept palette;
    // otherwise the CURRENTLY APPLIED palette (the one the server
    // painted from the settings document, or the last one applied
    // this session) wins over the device store: re-deriving from a
    // missing/stale device store here used to strip or swap the
    // server-painted palette in a layout effect, before the
    // appearance fetch could land — a first-paint blink of its own.
    applyPalette(getPalettePreview()?.previewId ?? getAppliedPaletteId() ?? getDevicePaletteId());
  } catch {
    /* theme is cosmetic — never let it break the panel */
  }
}

// ── Theme palette ────────────────────────────────────────────────────
// Settings → Appearance → Theme Colors. ONE ready-made palette
// (services/palettes.ts) colours the whole panel: its four role
// colors drive the theme variables through inline custom properties
// on <html> (inline properties beat the stylesheet's :root /
// [data-theme] rules). The Setting doc is the source of truth for
// the kept palette; localStorage + cookie are this device's cache
// of it for the pre-paint script in the root layout, rewritten
// whenever the doc value is applied. No kept palette → no inline
// override → the stylesheet's current orange rules, so nothing
// changes until a palette is kept.
export const DEFAULT_ADMIN_COLOR = '#f97316';
export const PALETTE_EVENT = 'admin:palette';
const PALETTE_KEY = 'admin-palette';
const PALETTE_COLORS_KEY = 'admin-palette-colors';
const ADMIN_COLOR_KEY = 'admin-color';

export const isValidHexColor = (value: string): boolean => /^#[0-9a-fA-F]{6}$/.test(value);

const PALETTE_VARS = [
  '--primary', '--primary-light', '--primary-soft', '--primary-dark',
  '--secondary', '--text', '--background', '--surface', '--surface-muted',
  '--border', '--text-soft', '--text-muted',
  '--sb-arrow-up', '--sb-arrow-down', '--sb-arrow-left', '--sb-arrow-right',
  '--sb-arrow-up-hover', '--sb-arrow-down-hover', '--sb-arrow-left-hover', '--sb-arrow-right-hover',
];

/** The device's kept palette id. A device that only carries the
 *  legacy admin-color hex resolves to the palette whose primary
 *  matches it (the migration path); null = nothing kept yet. */
export function getDevicePaletteId(): string | null {
  try {
    const stored = localStorage.getItem(PALETTE_KEY);
    if (stored && paletteById(stored)) return stored;
    const legacy = localStorage.getItem(ADMIN_COLOR_KEY);
    const migrated = paletteByPrimary(legacy && isValidHexColor(legacy) ? legacy : null);
    return migrated ? migrated.id : null;
  } catch {
    return null;
  }
}

/** The device's current primary color — the kept palette's primary,
 *  or the legacy stored hex. Kept for the dashboard chart ramps,
 *  which read a single base color imperatively. The APPLIED palette
 *  (server-painted from the document) wins over the device store,
 *  like everywhere else. */
export function getDeviceAdminColor(): string | null {
  const palette = paletteById(getAppliedPaletteId() ?? getDevicePaletteId());
  if (palette) return palette.dark.primary;
  try {
    const stored = localStorage.getItem(ADMIN_COLOR_KEY);
    return stored && isValidHexColor(stored) ? stored : null;
  } catch {
    return null;
  }
}

/** The palette CURRENTLY APPLIED to <html> — the root layout stamps
 *  it as the data-palette attribute when it server-paints the set
 *  palette, and applyPalette keeps the attribute in step with every
 *  application. It is the client's record of "the palette that is
 *  actually on screen", independent of what this device's stores
 *  happen to hold. */
export function getAppliedPaletteId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const applied = document.documentElement.getAttribute('data-palette');
    return applied && paletteById(applied) ? applied : null;
  } catch {
    return null;
  }
}

/** Applies a palette (or clears every palette override for null) to
 *  <html> for the CURRENT theme. Does not persist — persistPalette
 *  does. The Appearance picker's Apply/Revert flow uses this to
 *  preview and restore without touching any store. */
export function applyPalette(paletteId: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const root = document.documentElement;
    const palette = paletteById(paletteId);
    if (!palette) {
      for (const name of PALETTE_VARS) root.style.removeProperty(name);
      root.removeAttribute('data-palette');
      return;
    }
    root.setAttribute('data-palette', palette.id);
    const theme: DeviceTheme = root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    const vars = paletteVars(palette, theme);
    for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  } catch {
    /* palette is cosmetic — never let it break the panel */
  }
}

/** Writes a kept palette to every device store at once (inline vars,
 *  localStorage id + BOTH color sets for the pre-paint script, the
 *  cookie) and notifies consumers. The legacy admin-color store is
 *  kept in sync with the palette's primary (the same hex in both
 *  sets) so older readers stay consistent. */
export function persistPalette(paletteId: string): void {
  if (typeof window === 'undefined') return;
  try {
    const palette = paletteById(paletteId);
    if (!palette) return;
    localStorage.setItem(PALETTE_KEY, palette.id);
    localStorage.setItem(PALETTE_COLORS_KEY, JSON.stringify({ dark: palette.dark, light: palette.light }));
    localStorage.setItem(ADMIN_COLOR_KEY, palette.dark.primary);
    document.cookie = `${PALETTE_KEY}=${encodeURIComponent(palette.id)}; path=/; max-age=31536000; SameSite=Lax`;
    document.cookie = `${ADMIN_COLOR_KEY}=${encodeURIComponent(palette.dark.primary)}; path=/; max-age=31536000; SameSite=Lax`;
    applyPalette(palette.id);
    window.dispatchEvent(new CustomEvent(PALETTE_EVENT, { detail: palette.id }));
  } catch {
    /* palette is cosmetic — never let it break the panel */
  }
}

// ── Palette preview (Apply → explore → Keep/Revert) ─────────────
// Ahsan's flow: Apply puts the chosen palette on the WHOLE panel as
// a TEMPORARY preview and starts a 30-second countdown shown beside
// the Apply button — NO popup during the countdown, so the admin can
// switch panels and judge the colors in place. Only when the time
// completes does the Keep/Revert popup appear. The state lives HERE,
// in module state, not in the picker component: unmounting the
// Appearance panel (navigating away and back) must not cancel the
// preview or its countdown. NOTHING is persisted while previewing —
// no Setting write, no device store — so a refresh mid-preview comes
// back with the previously KEPT palette. Keeping — via the picker's
// Confirm during the countdown, or the global popup's Keep after it
// — persists through keepPreviewedPalette(); Revert restores the
// kept palette everywhere.
export const PALETTE_PREVIEW_EVENT = 'admin:palette-preview';

export interface PalettePreviewState {
  previewId: string;
  keptId: string | null;
  endAt: number;
  totalSeconds: number;
  phase: 'counting' | 'deciding';
}

let palettePreview: PalettePreviewState | null = null;
let palettePreviewTimer: ReturnType<typeof setTimeout> | null = null;

export function getPalettePreview(): PalettePreviewState | null {
  return palettePreview;
}

function emitPalettePreview(): void {
  try {
    window.dispatchEvent(new CustomEvent(PALETTE_PREVIEW_EVENT, { detail: palettePreview }));
  } catch {
    /* cosmetic */
  }
}

function clearPalettePreviewTimer(): void {
  if (palettePreviewTimer) {
    clearTimeout(palettePreviewTimer);
    palettePreviewTimer = null;
  }
}

/** Notifies the reactive palette consumers (usePalette/useAdminColor —
 *  the dashboard charts) that the panel's CURRENT palette changed
 *  without anything being persisted. persistPalette dispatches the
 *  same event on the keep path; the preview begin/revert paths must
 *  dispatch it too, or the CSS variables follow the preview while
 *  every JS-coloured element (donut ramp, revenue line, inventory
 *  bars, status ramp) stays on the KEPT palette — Ahsan's defect:
 *  previewing Sunset/Slate over a kept Indigo left the charts indigo. */
function emitPaletteChange(paletteId: string | null): void {
  try {
    window.dispatchEvent(new CustomEvent(PALETTE_EVENT, { detail: paletteId }));
  } catch {
    /* cosmetic */
  }
}

export function beginPalettePreview(previewId: string, totalSeconds: number, keptId: string | null): void {
  if (typeof window === 'undefined') return;
  clearPalettePreviewTimer();
  applyPalette(previewId);
  palettePreview = {
    previewId,
    keptId,
    endAt: Date.now() + totalSeconds * 1000,
    totalSeconds,
    phase: 'counting',
  };
  // AFTER the preview state exists: mounted reactive consumers
  // re-resolve against it (see usePalette), and components that
  // mount later resolve to the preview from their first render.
  emitPaletteChange(previewId);
  palettePreviewTimer = setTimeout(() => {
    if (!palettePreview) return;
    palettePreview = { ...palettePreview, phase: 'deciding' };
    emitPalettePreview();
  }, totalSeconds * 1000);
  emitPalettePreview();
}

/** Revert: restore the previously kept palette everywhere; the
 *  preview is forgotten and nothing was ever persisted. */
export function revertPalettePreview(): void {
  if (typeof window === 'undefined') return;
  clearPalettePreviewTimer();
  const keptId = palettePreview?.keptId ?? getDevicePaletteId();
  palettePreview = null;
  applyPalette(keptId);
  emitPaletteChange(keptId);
  emitPalettePreview();
}

/** Keep path: the caller persists the previewed palette first, then
 *  ends the preview (the applied vars already match it). */
export function endPalettePreview(): void {
  clearPalettePreviewTimer();
  palettePreview = null;
  emitPalettePreview();
}

/**
 * THE persist path for a previewed palette — shared by both ways a
 * preview can be kept: the picker's Confirm button (clicked during
 * the countdown) and the global popup's Keep (clicked after it).
 * Writes the Setting doc (palette + last-used, newest first,
 * de-duplicated, capped at 4), persists to the device stores, and
 * ends the preview — which also clears the countdown timer, so the
 * deciding phase can never fire afterwards. Resolves with the kept
 * palette id; throws on API failure (callers toast + revert).
 */
export async function keepPreviewedPalette(): Promise<string> {
  const preview = palettePreview;
  if (!preview) throw new Error('No palette preview is running.');
  const id = preview.previewId;
  // The Keep path is part of the UNIVERSAL appearance flow (the
  // decision popup can fire on any page), so it must not depend on
  // the Settings Lock: the last-used list comes from the shell
  // bootstrap (which serves the appearance section to any staff
  // session) and the write goes through the appearance-only route,
  // never the locked full-document read / gated document save.
  const { data } = await apiClient.get('/settings/bootstrap');
  const currentLastUsed = sanitizeLastUsed(data?.appearance?.paletteLastUsed);
  const nextLastUsed = [id, ...currentLastUsed.filter((entry) => entry !== id)].slice(0, 4);
  await apiClient.put('/settings/appearance', {
    appearance: { palette: id, paletteLastUsed: nextLastUsed },
  });
  persistPalette(id);
  endPalettePreview();
  return id;
}

/** Reactive view of the running palette preview (null when idle). */
export function usePalettePreview(): PalettePreviewState | null {
  const [state, setState] = useState<PalettePreviewState | null>(() => palettePreview);
  useEffect(() => {
    const sync = () => setState(palettePreview);
    sync();
    window.addEventListener(PALETTE_PREVIEW_EVENT, sync);
    return () => window.removeEventListener(PALETTE_PREVIEW_EVENT, sync);
  }, []);
  return state;
}

const defaultPalette = (): PaletteDef => paletteById(DEFAULT_PALETTE_ID) as PaletteDef;

/** The kept palette id as the SERVER read it from the admin-palette
 *  cookie, handed down by the root layout through AdminShell. The
 *  server render cannot read localStorage, so without this seed
 *  usePalette's initial state fell back to the DEFAULT palette on
 *  the server: every JS-coloured element (stat-card icons and dots,
 *  the chart ramps) painted Sunset Orange for the first frame and
 *  snapped to the kept palette on hydration — Ahsan's refresh blink.
 *  Seeding the initial state from the same cookie the layout paints
 *  the CSS variables from makes the server render, the hydration
 *  render and the first painted frame all carry the kept palette. */
export const PaletteSeedContext = createContext<string | null>(null);

/** The sidebar's collapsed state as the SERVER read it from the
 *  admin-sidebar cookie, handed down by the root layout through
 *  AdminShell — the same seed pattern as the palette above. The
 *  Sidebar used to initialise its state by reading localStorage /
 *  the data-sidebar attribute on the client: the server renders
 *  expanded, so a device with a collapsed preference produced
 *  different first-render HTML and React threw hydration error
 *  #418. Seeded from the cookie, both renders agree; the mount
 *  effect still re-syncs from localStorage (the device truth)
 *  after hydration. null = no cookie — render expanded. */
export const SidebarSeedContext = createContext<boolean | null>(null);

/** The panel's CURRENT palette: the PREVIEWED one while a preview
 *  runs, otherwise the APPLIED one (what the server painted from the
 *  settings document / the last application this session), otherwise
 *  the kept one (or the default). Resolved through this one function
 *  everywhere — initial state included — because a component that
 *  mounts mid-preview (the admin navigates to the Dashboard to judge
 *  the colors) missed the preview's start event and must still come
 *  up in the previewed palette, not the kept one stored on the
 *  device. Preferring the applied palette over the device store is
 *  also what stops JS-coloured elements (stat icons, chart ramps)
 *  from snapping to a stale device palette on hydration while the
 *  CSS variables already show the set one. */
function resolveCurrentPalette(): PaletteDef {
  return (
    paletteById(getPalettePreview()?.previewId ?? getAppliedPaletteId() ?? getDevicePaletteId()) ??
    defaultPalette()
  );
}

export function usePalette(): PaletteDef {
  const seedId = useContext(PaletteSeedContext);
  const [palette, setPalette] = useState<PaletteDef>(
    () => paletteById(seedId) ?? resolveCurrentPalette(),
  );
  useEffect(() => {
    const sync = () => setPalette(resolveCurrentPalette());
    sync();
    window.addEventListener(PALETTE_EVENT, sync);
    return () => window.removeEventListener(PALETTE_EVENT, sync);
  }, []);
  return palette;
}

/** The panel's current primary color (the kept palette's primary, or
 *  the default) — reactive: chart accents and ramps re-derive when
 *  the palette changes. */
export function useAdminColor(): string {
  return usePalette().dark.primary;
}

/**
 * Re-asserts the set theme onto <html>. Used as a safety net after
 * hydration, before the appearance fetch lands: it keeps the
 * first-paint theme in place for the first frames. When the server
 * painted the theme FROM THE SETTINGS DOCUMENT (data-ssr-theme),
 * the rendered attribute is the set theme — the device stores are
 * converged onto IT (persistTheme rewrites them), never the other
 * way round: re-asserting a stale device mode over the server paint
 * was a startup blink. On the non-authoritative path (no set theme
 * in the document, or the layout's read failed) the cached device
 * theme is re-asserted as before. The fetch that follows converges
 * the panel on the Setting doc's universal palette + mode — the doc
 * wins (see fetchAndApplyAppearance).
 */
export function reassertDeviceTheme(): void {
  if (typeof window === 'undefined') return;
  try {
    if (document.documentElement.getAttribute('data-ssr-theme') === '1') {
      const rendered = document.documentElement.getAttribute('data-theme');
      if (rendered === 'dark' || rendered === 'light') {
        persistTheme(rendered);
        return;
      }
    }
  } catch {
    /* fall through to the device re-assert */
  }
  const deviceTheme = getDeviceTheme();
  if (deviceTheme) persistTheme(deviceTheme);
}

/**
 * Applies the saved Appearance settings to the running panel. Before this
 * existed, Settings → Appearance wrote to the database but nothing ever
 * read the values back — the theme came only from the header toggle's
 * localStorage key, the sidebar from its own key, and the animation /
 * breadcrumb preferences did nothing at all.
 */
export function applyAppearance(appearance: AppearanceSettings | undefined): void {
  if (!appearance || typeof window === 'undefined') return;

  try {
    // Theme mode — the universal `mode` field wins over the legacy
    // `theme` select value whenever both are present: mode is what
    // the TopBar toggle writes and what every device converges on.
    // Routed through persistTheme so the attribute, localStorage
    // and the SSR cookie always move together — the device stores
    // are a cache of the doc, rewritten by this application.
    const mode =
      appearance.mode === 'dark' || appearance.mode === 'light' ? appearance.mode : null;
    if (mode) {
      persistTheme(mode);
    } else if (appearance.theme === 'Dark') {
      persistTheme('dark');
    } else if (appearance.theme === 'Light') {
      persistTheme('light');
    } else if (appearance.theme === 'System') {
      localStorage.removeItem('theme');
      document.cookie = 'theme=; path=/; max-age=0; SameSite=Lax';
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      document.documentElement.setAttribute('data-theme', prefersDark ? 'dark' : 'light');
    }

    // Compact sidebar — share the sidebar's own storage key and notify the
    // mounted sidebar so the change is visible without a reload. The
    // cookie mirrors the choice for the server layout's hydration
    // seed (see SidebarSeedContext).
    if (typeof appearance.compactSidebar === 'boolean') {
      localStorage.setItem('admin-sidebar', appearance.compactSidebar ? 'collapsed' : 'expanded');
      document.cookie = `admin-sidebar=${appearance.compactSidebar ? 'collapsed' : 'expanded'}; path=/; max-age=31536000; SameSite=Lax`;
      window.dispatchEvent(new Event(SIDEBAR_PREF_EVENT));
    }

    // Breadcrumbs — TopBar reads this key and listens for the event.
    if (typeof appearance.showBreadcrumbs === 'boolean') {
      localStorage.setItem('admin-breadcrumbs', appearance.showBreadcrumbs ? '1' : '0');
      window.dispatchEvent(new Event(BREADCRUMBS_PREF_EVENT));
    }

    // Animations — a data attribute the global CSS keys off.
    if (typeof appearance.enableAnimations === 'boolean') {
      document.documentElement.setAttribute(
        'data-animations',
        appearance.enableAnimations ? 'on' : 'off',
      );
    }

    // Theme palette — the ONE kept palette colours the whole panel
    // (and the storefront, which reads the same palette from the
    // public endpoint). Resolution migrates the legacy per-target
    // hexes — admin color first — when no palette id is stored yet.
    const paletteId = resolvePaletteId(appearance);
    if (paletteId) {
      persistPalette(paletteId);
    }
  } catch {
    /* appearance is cosmetic — never let it break the panel */
  }
}

/** Loads the shell bootstrap slice once and applies its Appearance
 *  section. The bootstrap read (GET /settings/bootstrap) serves the
 *  appearance section + language to ANY staff session — the full
 *  settings document requires Settings view, but the universal theme
 *  must converge for every signed-in user, roles without Settings
 *  access included. */
export async function fetchAndApplyAppearance(): Promise<void> {
  try {
    const { data } = await apiClient.get('/settings/bootstrap');
    const appearance = data?.appearance as AppearanceSettings | undefined;
    if (!appearance) return;

    // SERVER precedence for the THEME (kept palette + mode): the
    // Setting doc is the single source of truth, universal across
    // every browser and device (Ahsan: the theme he set was right
    // only on the browser he set it on — a fresh login elsewhere
    // showed a different theme, because the per-device copy ruled).
    // Whatever this device cached (localStorage, cookies) is only
    // a cache: applyAppearance applies the doc's palette + mode and
    // persistPalette/persistTheme rewrite the cache from them, so a
    // stale device copy can never survive a load once the settings
    // have arrived. (A brand-new browser may paint the default for
    // its very first load, until this fetch lands — then it snaps
    // to the server theme and caches it.)
    // The ONE exception is a running palette PREVIEW: it stays
    // local-until-Keep by design, so the palette fields are held
    // back while one is active. Keep writes the doc — and from that
    // moment the kept palette is universal anyway.
    // The SIDEBAR keeps device precedence (unchanged, not part of
    // the theme): the server value may only seed a device with no
    // stored choice of its own — a server compactSidebar that
    // disagreed with the admin's own toggle flipped the sidebar
    // after every login, the fetch being the last writer.
    let deviceSidebar: string | null = null;
    try {
      deviceSidebar = localStorage.getItem('admin-sidebar');
    } catch {
      /* storage unavailable — the server value may seed */
    }
    const toApply: AppearanceSettings = { ...appearance };
    if (deviceSidebar) delete toApply.compactSidebar;
    if (getPalettePreview()) {
      delete toApply.palette;
      delete toApply.adminColor;
      delete toApply.storefrontColor;
    }
    applyAppearance(toApply);
  } catch {
    /* settings may be unreachable — the panel keeps its local defaults */
  }
}
