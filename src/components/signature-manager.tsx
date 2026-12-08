"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import { Plus, Star, Trash2 } from "lucide-react";
import { saveSignaturesAction } from "@/app/(app)/actions";
import { fillTemplate, recipientVars, senderVars } from "@/lib/merge";
import { DEFAULT_FIELDS, SIGNATURE_STYLES, SIGNATURE_TAGS, type SignatureConfig, type SignatureFields } from "@/lib/signature";
import { EmailFrame } from "./email-frame";
import { buttonStyles, cn, inputStyles } from "./ui";

type IdentityOption = { id: string; address: string; name: string | null; project: string | null };

const FIELD_LABELS: [keyof SignatureFields, string, string][] = [
  ["name", "Name", "{{sender_name}}"],
  ["title", "Title", "Founder"],
  ["company", "Company", "{{project}}"],
  ["phone", "Phone", "+91 98765 43210"],
  ["website", "Website", "example.com"],
  ["logo", "Logo URL", "https://…/logo.png"],
];

export function SignatureManager({ initial, identities }: { initial: SignatureConfig; identities: IdentityOption[] }) {
  const [cfg, setCfg] = useState<SignatureConfig>(initial);
  const [selected, setSelected] = useState<string | null>(initial.items[0]?.id ?? null);
  const [fields, setFields] = useState<SignatureFields>(DEFAULT_FIELDS);
  const [style, setStyle] = useState(SIGNATURE_STYLES[1].id);
  const [dirty, setDirty] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, start] = useTransition();
  const htmlRef = useRef<HTMLTextAreaElement>(null);

  const sig = cfg.items.find((s) => s.id === selected) ?? null;
  const sample = identities[0];
  const previewVars = useMemo(
    () => ({
      ...(sample ? senderVars({ name: sample.name, address: sample.address, project: sample.project }) : senderVars({ address: "you@example.com" })),
      ...recipientVars("Ada Lovelace <ada@example.com>"),
    }),
    [sample],
  );

  function update(next: SignatureConfig) {
    setCfg(next);
    setDirty(true);
    setMessage(null);
  }

  function patchSig(patch: Partial<{ name: string; html: string }>) {
    if (!sig) return;
    update({ ...cfg, items: cfg.items.map((s) => (s.id === sig.id ? { ...s, ...patch } : s)) });
  }

  function build(styleId = style, f = fields) {
    return SIGNATURE_STYLES.find((s) => s.id === styleId)!.build(f);
  }

  function add() {
    const id = crypto.randomUUID();
    const item = { id, name: `Signature ${cfg.items.length + 1}`, html: build() };
    update({ ...cfg, items: [...cfg.items, item], defaultId: cfg.defaultId ?? id });
    setSelected(id);
  }

  function remove(id: string) {
    if (!confirm("Delete this signature?")) return;
    const items = cfg.items.filter((s) => s.id !== id);
    update({ ...cfg, items, defaultId: cfg.defaultId === id ? (items[0]?.id ?? null) : cfg.defaultId });
    setSelected(items[0]?.id ?? null);
  }

  function insertTag(tag: string) {
    const el = htmlRef.current;
    if (!el || !sig) return;
    const text = `{{${tag}}}`;
    const start = el.selectionStart ?? sig.html.length;
    const end = el.selectionEnd ?? sig.html.length;
    patchSig({ html: sig.html.slice(0, start) + text + sig.html.slice(end) });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + text.length, start + text.length);
    });
  }

  function save() {
    start(async () => {
      const res = await saveSignaturesAction(cfg);
      if ("error" in res) setMessage({ ok: false, text: res.error ?? "Could not save" });
      else {
        setDirty(false);
        setMessage({ ok: true, text: "Saved. New emails use these signatures." });
      }
    });
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        {cfg.items.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => setSelected(s.id)}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-sm",
              s.id === selected ? "border-accent bg-accent/10 text-fg" : "border-border text-muted hover:text-fg",
            )}
          >
            {cfg.defaultId === s.id && <Star className="size-3 fill-amber-400 text-amber-400" aria-label="Default" />}
            {s.name || "Untitled"}
          </button>
        ))}
        <button type="button" onClick={add} className={cn(buttonStyles.secondary, "h-8")}>
          <Plus className="size-4" /> New signature
        </button>
      </div>

      {sig ? (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-end gap-2">
              <label className="min-w-0 flex-1 text-xs text-muted">
                Name
                <input value={sig.name} onChange={(e) => patchSig({ name: e.target.value })} className={cn(inputStyles, "mt-1")} />
              </label>
              <label className="inline-flex h-9 items-center gap-2 text-sm">
                <input type="checkbox" checked={cfg.defaultId === sig.id} onChange={(e) => update({ ...cfg, defaultId: e.target.checked ? sig.id : null })} />
                Default
              </label>
              <button type="button" onClick={() => remove(sig.id)} className={buttonStyles.danger} aria-label="Delete signature">
                <Trash2 className="size-4" />
              </button>
            </div>

            <details className="rounded-lg border border-border">
              <summary className="cursor-pointer select-none px-3 py-2 text-sm font-medium">Build from a style</summary>
              <div className="space-y-3 border-t border-border p-3">
                <div className="flex flex-wrap gap-1.5">
                  {SIGNATURE_STYLES.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setStyle(s.id)}
                      className={cn("h-8 rounded-lg border px-3 text-sm", style === s.id ? "border-accent bg-accent/10" : "border-border text-muted hover:text-fg")}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {FIELD_LABELS.map(([key, label, placeholder]) => (
                    <label key={key} className="text-xs text-muted">
                      {label}
                      <input value={fields[key]} placeholder={placeholder} onChange={(e) => setFields({ ...fields, [key]: e.target.value })} className={cn(inputStyles, "mt-1")} />
                    </label>
                  ))}
                  <label className="text-xs text-muted">
                    Accent colour
                    <input type="color" value={fields.color} onChange={(e) => setFields({ ...fields, color: e.target.value })} className="mt-1 block h-9 w-16 cursor-pointer rounded-lg border border-border bg-surface" />
                  </label>
                </div>
                <button type="button" onClick={() => patchSig({ html: build() })} className={buttonStyles.secondary}>
                  Apply to this signature
                </button>
                <p className="text-xs text-muted">Replaces the HTML below. Any field can use tags such as {"{{sender_name}}"}.</p>
              </div>
            </details>

            <div>
              <div className="mb-1 flex items-center justify-between text-xs text-muted">
                <span>HTML</span>
              </div>
              <textarea
                ref={htmlRef}
                value={sig.html}
                onChange={(e) => patchSig({ html: e.target.value })}
                rows={8}
                spellCheck={false}
                className="w-full rounded-lg border border-border bg-surface p-3 font-mono text-xs leading-relaxed focus:outline-none focus:ring-2 focus:ring-accent/40"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {SIGNATURE_TAGS.map((t) => (
                  <button
                    key={t.tag}
                    type="button"
                    title={t.hint}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => insertTag(t.tag)}
                    className="rounded-md border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] hover:border-accent hover:text-accent"
                  >
                    {`{{${t.tag}}}`}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-xs text-muted">
                Tags fill in per email. In a CSV bulk send, every CSV column works too, e.g. {"{{company}}"}. Add a fallback with {"{{first_name|there}}"}.
              </p>
            </div>
          </div>

          <div className="min-w-0">
            <p className="mb-1 text-xs text-muted">
              Preview{sample ? ` · from ${sample.address} to ada@example.com` : ""}
            </p>
            <EmailFrame html={`<p style="margin:0 0 16px;color:#6b7280">Hi Ada, …</p>${fillTemplate(sig.html, previewVars, { html: true })}`} text={null} />
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted">No signatures yet. Create one and it&apos;s added to the emails you send.</p>
      )}

      {identities.length > 0 && cfg.items.length > 0 && (
        <div>
          <p className="mb-2 text-xs font-medium text-muted">Signature per From address</p>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {identities.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{i.address}</span>
                <select
                  value={cfg.byIdentity[i.id] ?? ""}
                  onChange={(e) => {
                    const byIdentity = { ...cfg.byIdentity };
                    if (e.target.value) byIdentity[i.id] = e.target.value;
                    else delete byIdentity[i.id];
                    update({ ...cfg, byIdentity });
                  }}
                  className="rounded-lg border border-border bg-surface px-2 py-1 text-sm"
                >
                  <option value="">Default{cfg.defaultId ? ` (${cfg.items.find((s) => s.id === cfg.defaultId)?.name})` : " (none)"}</option>
                  <option value="none">No signature</option>
                  {cfg.items.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={save} disabled={saving || !dirty} className={buttonStyles.primary}>
          {saving ? "Saving…" : "Save signatures"}
        </button>
        {message && <span className={cn("text-sm", message.ok ? "text-emerald-600" : "text-danger")}>{message.text}</span>}
        {dirty && !message && <span className="text-xs text-muted">Unsaved changes</span>}
      </div>
    </div>
  );
}
