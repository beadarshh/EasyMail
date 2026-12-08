// Signature types and ready-made styles. Plain module: used by the settings editor and the server.

export type Signature = { id: string; name: string; html: string };

export type SignatureConfig = {
  items: Signature[];
  /** Used when a From address has no signature of its own. */
  defaultId: string | null;
  /** Per From address (identity id) → signature id, or "none" to send without one. */
  byIdentity: Record<string, string>;
};

export const EMPTY_SIGNATURES: SignatureConfig = { items: [], defaultId: null, byIdentity: {} };

/** Which signature a From address uses, or null. */
export function signatureFor(cfg: SignatureConfig, identityId: string | undefined): Signature | null {
  const pick = (identityId && cfg.byIdentity[identityId]) || cfg.defaultId;
  if (!pick || pick === "none") return null;
  return cfg.items.find((s) => s.id === pick) ?? null;
}

/** Tags a signature can use. CSV columns work too when bulk sending. */
export const SIGNATURE_TAGS = [
  { tag: "sender_name", hint: "From name" },
  { tag: "sender_email", hint: "From address" },
  { tag: "project", hint: "Project of the From address" },
  { tag: "first_name", hint: "Recipient's first name" },
  { tag: "email", hint: "Recipient's address" },
  { tag: "date", hint: "Today, e.g. 8 December 2026" },
  { tag: "year", hint: "Current year" },
];

export type SignatureFields = {
  name: string;
  title: string;
  company: string;
  phone: string;
  website: string;
  logo: string;
  color: string;
};

export const DEFAULT_FIELDS: SignatureFields = {
  name: "{{sender_name}}",
  title: "",
  company: "{{project}}",
  phone: "",
  website: "",
  logo: "",
  color: "#6366f1",
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const href = (url: string) => (/^https?:\/\//i.test(url) || url.startsWith("{{") ? url : `https://${url}`);

function lines(f: SignatureFields, color: string) {
  const out: string[] = [];
  const role = [f.title, f.company].filter(Boolean).map(esc).join(" · ");
  if (role) out.push(`<span style="color:#6b7280">${role}</span>`);
  const contact = [
    f.phone && `<a href="tel:${esc(f.phone.replace(/[^\d+]/g, ""))}" style="color:${color};text-decoration:none">${esc(f.phone)}</a>`,
    f.website && `<a href="${esc(href(f.website))}" style="color:${color};text-decoration:none">${esc(f.website.replace(/^https?:\/\//, ""))}</a>`,
  ].filter(Boolean);
  if (contact.length) out.push(contact.join(' <span style="color:#d1d5db">|</span> '));
  return out;
}

/** Email-safe HTML (inline styles, tables) for each style, so it renders in Gmail and Outlook. */
export const SIGNATURE_STYLES: { id: string; label: string; build: (f: SignatureFields) => string }[] = [
  {
    id: "simple",
    label: "Simple",
    build: (f) =>
      `<p style="margin:0;font-family:Arial,sans-serif;font-size:13px;line-height:1.5;color:#374151">--<br><strong>${esc(f.name)}</strong>${lines(f, f.color)
        .map((l) => `<br>${l}`)
        .join("")}</p>`,
  },
  {
    id: "accent",
    label: "Accent bar",
    build: (f) =>
      `<table cellpadding="0" cellspacing="0" border="0" style="font-family:Arial,sans-serif;font-size:13px;line-height:1.5;color:#374151"><tr><td style="border-left:3px solid ${esc(f.color)};padding-left:12px"><strong style="font-size:14px;color:#111827">${esc(f.name)}</strong>${lines(f, f.color)
        .map((l) => `<br>${l}`)
        .join("")}</td></tr></table>`,
  },
  {
    id: "logo",
    label: "Logo",
    build: (f) =>
      `<table cellpadding="0" cellspacing="0" border="0" style="font-family:Arial,sans-serif;font-size:13px;line-height:1.5;color:#374151"><tr>${
        f.logo
          ? `<td style="padding-right:14px;vertical-align:middle"><img src="${esc(f.logo)}" alt="" width="56" height="56" style="display:block;border-radius:8px;width:56px;height:56px"></td><td style="border-left:1px solid #e5e7eb;padding-left:14px;vertical-align:middle">`
          : `<td style="vertical-align:middle">`
      }<strong style="font-size:14px;color:${esc(f.color)}">${esc(f.name)}</strong>${lines(f, f.color)
        .map((l) => `<br>${l}`)
        .join("")}</td></tr></table>`,
  },
  {
    id: "card",
    label: "Card",
    build: (f) =>
      `<table cellpadding="0" cellspacing="0" border="0" style="font-family:Arial,sans-serif;font-size:13px;line-height:1.5;color:#374151;border:1px solid #e5e7eb;border-radius:10px"><tr><td style="background:${esc(f.color)};width:6px;border-radius:10px 0 0 10px">&nbsp;</td><td style="padding:12px 16px"><strong style="font-size:15px;color:#111827">${esc(f.name)}</strong>${lines(f, f.color)
        .map((l) => `<br>${l}`)
        .join("")}</td></tr></table>`,
  },
];
