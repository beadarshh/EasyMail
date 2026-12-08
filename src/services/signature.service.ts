import "server-only";
import { EMPTY_SIGNATURES, type SignatureConfig } from "@/lib/signature";
import { getSetting, setSetting } from "./settings.service";

// Signatures are a handful of small HTML snippets: one row in the settings table, no migration.
const KEY = "signatures";

export async function getSignatures(): Promise<SignatureConfig> {
  const cfg = await getSetting<SignatureConfig>(KEY);
  return { ...EMPTY_SIGNATURES, ...(cfg ?? {}) };
}

export async function saveSignatures(cfg: SignatureConfig) {
  const ids = new Set(cfg.items.map((s) => s.id));
  // Drop references to signatures that no longer exist.
  const byIdentity = Object.fromEntries(Object.entries(cfg.byIdentity).filter(([, v]) => v === "none" || ids.has(v)));
  await setSetting(KEY, { items: cfg.items, defaultId: cfg.defaultId && ids.has(cfg.defaultId) ? cfg.defaultId : null, byIdentity });
}
