// Merge tags and CSV parsing, shared by the compose form (preview) and the server (sending).
// Tags look like {{name}} or {{ first name | there }} (a fallback after the bar).

export type MergeVars = Record<string, string | null | undefined>;

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** "First Name" → "first_name", so tags match CSV headers however they're spelled. */
export function tagKey(s: string) {
  return s
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

const TAG_RE = /\{\{\s*([^{}|]+?)\s*(?:\|\s*([^{}]*?)\s*)?\}\}/g;

/**
 * Replaces {{tags}} with values. Unknown or empty tags use their fallback, or become empty.
 * With `html`, values are escaped (a CSV cell can't inject markup into the email).
 */
export function fillTemplate(template: string, vars: MergeVars, opts: { html: boolean }) {
  const map = new Map<string, string>();
  for (const [k, v] of Object.entries(vars)) if (v != null && String(v).trim() !== "") map.set(tagKey(k), String(v).trim());
  return template.replace(TAG_RE, (_m, key: string, fallback?: string) => {
    const value = map.get(tagKey(key)) ?? (fallback ?? "");
    return opts.html ? escapeHtml(value) : value;
  });
}

/** Tag names used in the given templates, e.g. ["name", "company"]. */
export function usedTags(...templates: string[]) {
  const out = new Set<string>();
  for (const t of templates) for (const m of t.matchAll(TAG_RE)) out.add(tagKey(m[1]));
  return [...out];
}

/** RFC 4180 CSV: quoted fields, escaped quotes, commas/newlines inside quotes, CRLF, BOM. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  // Excel in some locales saves with semicolons; pick whichever separator the header uses more.
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === sep) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

export function findEmailColumn(columns: string[]) {
  const n = (c: string) => c.toLowerCase().trim();
  return (
    columns.find((c) => ["email", "e-mail", "email address", "to"].includes(n(c))) ??
    columns.find((c) => /e-?mail/.test(n(c))) ??
    columns[0] ??
    ""
  );
}

/** Recipients per server call in a bulk send (Resend's batch endpoint takes up to 100). */
export const BULK_CHUNK = 50;

export type BulkRecipient = { email: string; vars: Record<string, string> };

export type CsvList = {
  columns: string[];
  emailColumn: string;
  recipients: BulkRecipient[];
  invalid: { row: number; value: string }[];
  duplicates: number;
};

const EMAIL_RE = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]{2,}$/;

/** Turns CSV text into unique, valid recipients, each carrying its row as merge variables. */
export function csvToRecipients(text: string, emailColumn?: string): CsvList {
  const [header = [], ...body] = parseCsv(text);
  const columns = header.map((h, i) => h.trim() || `column_${i + 1}`);
  const col = emailColumn && columns.includes(emailColumn) ? emailColumn : findEmailColumn(columns);
  const idx = columns.indexOf(col);
  const seen = new Set<string>();
  const recipients: BulkRecipient[] = [];
  const invalid: CsvList["invalid"] = [];
  let duplicates = 0;
  body.forEach((cells, i) => {
    const email = (cells[idx] ?? "").trim().replace(/^mailto:/i, "");
    if (!EMAIL_RE.test(email)) {
      invalid.push({ row: i + 2, value: email });
      return;
    }
    const key = email.toLowerCase();
    if (seen.has(key)) {
      duplicates++;
      return;
    }
    seen.add(key);
    const vars: Record<string, string> = {};
    columns.forEach((c, j) => (vars[c] = (cells[j] ?? "").trim()));
    recipients.push({ email, vars });
  });
  return { columns, emailColumn: col, recipients, invalid, duplicates };
}

/** Variables every email gets, on top of CSV columns: who sends it and when. */
export function senderVars(s: { name?: string | null; address: string; project?: string | null }, now = new Date()): MergeVars {
  return {
    sender_name: s.name || s.address.split("@")[0],
    sender_email: s.address,
    project: s.project ?? "",
    date: now.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }),
    year: String(now.getFullYear()),
  };
}

/** Recipient variables for a plain send, where there's no CSV row. */
export function recipientVars(address: string): MergeVars {
  const m = address.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  const email = (m?.[2] ?? address).trim();
  const name = m?.[1]?.trim() || "";
  return { email, recipient_email: email, name, first_name: name.split(/\s+/)[0] ?? "" };
}

/** Plain-text alternative for the HTML body. */
export function htmlToText(html: string) {
  return html
    .replace(/<(style|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<(br\s*\/?|\/p|\/div|\/li|\/h\d|\/tr)>/gi, "\n")
    .replace(/<li>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Wraps a rendered signature the way Gmail does, so clients can recognise and trim it. */
export function signatureBlock(html: string) {
  return html.trim() ? `<div class="easymail-signature" style="margin-top:16px">${html}</div>` : "";
}

/** Body + signature + quoted reply, in the order a reader expects. */
export function assembleHtml(body: string, signature: string, quoted?: string | null) {
  return `${body}${signatureBlock(signature)}${quoted ? `<br>${quoted}` : ""}`;
}
