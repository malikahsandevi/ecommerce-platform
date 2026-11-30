"use client";

import { useEffect, useState } from "react";
import { apiClient } from "./api";

/**
 * Store identity (Settings → General / Store Information) — the
 * public name, contact and address the order print documents
 * (invoice / packing slip) head themselves with. It rides the shell
 * bootstrap (GET /settings/bootstrap → `store`), readable by every
 * staff session like the currency and the timezone, because printing
 * follows the Orders view permission — a role with no Settings view
 * must still print a headed invoice. Mirrors the storeTime plumbing:
 * a localStorage mirror lets the first render after a reload already
 * carry the identity. An empty store name falls back to "Store" —
 * the exact fallback the storefront uses (storefront/lib/api.ts
 * getStoreName) — so a not-yet-configured store still prints a
 * sensible document.
 */

export interface StoreAddress {
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
}

export interface StoreInfo {
  name: string;
  tagline: string;
  email: string;
  phone: string;
  businessName: string;
  website: string;
  address: StoreAddress;
}

export const STORE_FALLBACK_NAME = "Store";

const STORAGE_KEY = "admin-store-info";
export const STORE_INFO_EVENT = "admin:store-info";

const EMPTY: StoreInfo = {
  name: "",
  tagline: "",
  email: "",
  phone: "",
  businessName: "",
  website: "",
  address: {},
};

let active: StoreInfo | null = null;

const normalize = (raw: unknown): StoreInfo => {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const addr = (r.address && typeof r.address === "object" ? r.address : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  return {
    name: str(r.name),
    tagline: str(r.tagline),
    email: str(r.email),
    phone: str(r.phone),
    businessName: str(r.businessName),
    website: str(r.website),
    address: {
      addressLine1: str(addr.addressLine1),
      addressLine2: str(addr.addressLine2),
      city: str(addr.city),
      state: str(addr.state),
      postalCode: str(addr.postalCode),
      country: str(addr.country),
    },
  };
};

export function getStoreInfo(): StoreInfo {
  if (active) return active;
  if (typeof window !== "undefined") {
    try {
      const cached = window.localStorage.getItem(STORAGE_KEY);
      if (cached) return normalize(JSON.parse(cached));
    } catch {
      /* storage unavailable — fall through */
    }
  }
  return EMPTY;
}

/** The display name: the configured store name, else the storefront's
 *  own "Store" fallback. */
export function storeDisplayName(info: StoreInfo): string {
  return info.name.trim() ? info.name : STORE_FALLBACK_NAME;
}

export function applyStoreInfo(raw: unknown): void {
  active = normalize(raw);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(active));
    } catch {
      /* non-fatal */
    }
    window.dispatchEvent(new Event(STORE_INFO_EVENT));
  }
}

/** Loads the store identity once from the shell bootstrap. */
export async function fetchAndApplyStoreInfo(): Promise<void> {
  try {
    const { data } = await apiClient.get("/settings/bootstrap");
    if (data?.store) applyStoreInfo(data.store);
  } catch {
    /* settings may be unreachable — the cached identity stands */
  }
}

/** Subscribes a component to the store identity, loading it on mount. */
export function useStoreInfo(): StoreInfo {
  const [info, setInfo] = useState<StoreInfo>(() => getStoreInfo());
  useEffect(() => {
    const update = () => setInfo(getStoreInfo());
    update();
    void fetchAndApplyStoreInfo();
    window.addEventListener(STORE_INFO_EVENT, update);
    window.addEventListener("storage", update);
    return () => {
      window.removeEventListener(STORE_INFO_EVENT, update);
      window.removeEventListener("storage", update);
    };
  }, []);
  return info;
}

/** The store's postal address as printable lines (empty parts drop). */
export function storeAddressLines(info: StoreInfo): string[] {
  const a = info.address;
  const locality = [a.city, a.state, a.postalCode].filter(Boolean).join(", ");
  return [a.addressLine1, a.addressLine2, locality, a.country].filter(
    (line): line is string => Boolean(line && line.trim()),
  );
}
