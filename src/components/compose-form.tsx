"use client";

import { useActionState, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Bold, ChevronDown, Italic, Link2, List, ListOrdered, MoreHorizontal, Paperclip, Quote, Send, Users, X } from "lucide-react";
import { sendBulkChunk, sendEmail } from "@/app/(app)/compose/actions";
import { assembleHtml, BULK_CHUNK, fillTemplate, recipientVars, senderVars, usedTags, type CsvList, type MergeVars } from "@/lib/merge";
import { signatureFor, type SignatureConfig } from "@/lib/signature";
import { BulkCsvPanel, BulkProgress, type BulkRun, type CsvState } from "./compose-bulk";
import { EmailFrame } from "./email-frame";
import { buttonStyles, Card, cn } from "./ui";

type IdentityOption = { id: string; label: string; name: string | null; address: string; project: string | null };

type Props = {
  identities: IdentityOption[];
  defaults: { identityId?: string; to?: string; cc?: string; subject?: string; html?: string; quotedHtml?: string; replyToEmailId?: string };
  quota: { allowed: boolean; level: "ok" | "warn" | "blocked"; remainingToday: number; remainingMonth: number; reason?: string };
  maxAttachmentMb: number;
  signatures: SignatureConfig;
  /** Bulk (CSV) mode is offered for new messages, not replies or forwards. */
  allowBulk: boolean;
};

export function ComposeForm({ identities, defaults, quota, maxAttachmentMb, signatures, allowBulk }: Props) {
  const router = useRouter();
  const [state, action, pending] = useActionState(sendEmail, undefined);
  const [mode, setMode] = useState<"single" | "bulk">("single");
  const [identityId, setIdentityId] = useState(defaults.identityId ?? identities[0]?.id ?? "");
  const [to, setTo] = useState(defaults.to ?? "");
  const [subject, setSubject] = useState(defaults.subject ?? "");
  const [html, setHtml] = useState(defaults.html ?? "");
  const [signatureId, setSignatureId] = useState(() => signatureFor(signatures, identityId)?.id ?? "");
  const [showCc, setShowCc] = useState(!!defaults.cc);
  const [showQuote, setShowQuote] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [csv, setCsv] = useState<CsvState | null>(null);
  const [run, setRun] = useState<BulkRun | null>(null);
  const stopRef = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  const lastField = useRef<"subject" | "body">("body");

  const editor = useEditor({
    extensions: [StarterKit.configure({ link: { openOnClick: false, autolink: true } })],
    content: defaults.html ?? "",
    immediatelyRender: false,
    onUpdate: ({ editor }) => setHtml(editor.getHTML()),
    onFocus: () => (lastField.current = "body"),
  });

  const identity = identities.find((i) => i.id === identityId);
  const signature = signatures.items.find((s) => s.id === signatureId) ?? null;
  const bulk = mode === "bulk";
  const totalMb = files.reduce((a, f) => a + f.size, 0) / 1024 / 1024;
  const tooBig = totalMb > maxAttachmentMb;
  const recipients = csv?.list.recipients ?? [];
  const overQuota = bulk && recipients.length > quota.remainingToday;
  const busy = pending || !!run?.running;

  const baseVars = useMemo<MergeVars>(
    () => (identity ? senderVars({ name: identity.name, address: identity.address, project: identity.project }) : {}),
    [identity],
  );

  // Tags in the subject/body that no CSV column or built-in provides (they'd be sent blank).
  const unknownTags = useMemo(() => {
    if (!bulk || !csv) return [];
    const known = new Set([...Object.keys(baseVars), ...Object.keys(recipientVars("")), ...csv.list.columns].map((k) => k.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_")));
    return usedTags(subject, html).filter((t) => !known.has(t));
  }, [bulk, csv, baseVars, subject, html]);

  const signaturePreview = signature
    ? fillTemplate(
        signature.html,
        { ...baseVars, ...(bulk ? { ...recipientVars(recipients[0]?.email ?? ""), ...recipients[0]?.vars } : recipientVars(to.split(",")[0] ?? "")) },
        { html: true },
      )
    : "";

  function changeIdentity(id: string) {
    setIdentityId(id);
    setSignatureId(signatureFor(signatures, id)?.id ?? "");
  }

  function syncFiles(next: File[]) {
    setFiles(next);
    // Keep the real <input type=file> in sync so FormData carries the files.
    const dt = new DataTransfer();
    next.forEach((f) => dt.items.add(f));
    if (fileInput.current) fileInput.current.files = dt.files;
  }

  function insertTag(tag: string) {
    const text = `{{${tag}}}`;
    if (lastField.current === "subject" && subjectRef.current) {
      const el = subjectRef.current;
      const start = el.selectionStart ?? subject.length;
      const end = el.selectionEnd ?? subject.length;
      const next = subject.slice(0, start) + text + subject.slice(end);
      setSubject(next);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(start + text.length, start + text.length);
      });
    } else editor?.chain().focus().insertContent(text).run();
  }

  /** What one recipient will get: used for the preview, mirroring the server. */
  function render(vars: MergeVars, personalise: boolean) {
    const sig = signature ? fillTemplate(signature.html, vars, { html: true }) : "";
    const body = personalise ? fillTemplate(html, vars, { html: true }) : html;
    return assembleHtml(body, sig, bulk ? null : defaults.quotedHtml);
  }

  async function sendBulk() {
    if (!csv || !recipients.length || !identityId) return;
    if (!confirm(`Send ${recipients.length} personalised email${recipients.length === 1 ? "" : "s"} from ${identity?.address}?`)) return;
    stopRef.current = false;
    const batchId = crypto.randomUUID();
    let current: BulkRun = { total: recipients.length, done: 0, sent: 0, failed: [], running: true };
    setRun(current);
    for (let i = 0; i < recipients.length; i += BULK_CHUNK) {
      if (stopRef.current) {
        current = { ...current, stopped: true };
        break;
      }
      const chunk = recipients.slice(i, i + BULK_CHUNK);
      const fd = new FormData();
      fd.set("payload", JSON.stringify({ identityId, subject, html, signatureId: signatureId || null, batchId, recipients: chunk }));
      files.forEach((f) => fd.append("attachments", f));
      let res: Awaited<ReturnType<typeof sendBulkChunk>>;
      try {
        res = await sendBulkChunk(fd);
      } catch (err) {
        res = { error: (err as Error).message || "Network error" };
      }
      if ("error" in res) {
        current = { ...current, done: current.done + chunk.length, error: res.error, failed: [...current.failed, ...chunk.map((r) => ({ email: r.email, error: res.error }))] };
        setRun(current);
        break;
      }
      current = { ...current, done: current.done + chunk.length, sent: current.sent + res.sent, failed: [...current.failed, ...res.failed] };
      setRun(current);
    }
    setRun({ ...current, running: false });
    router.refresh();
  }

  if (!identities.length) {
    return (
      <Card className="p-6 text-sm">
        Add a sending address under <a href="/projects" className="text-accent underline">Projects</a> first. It must be on a
        domain verified in Resend.
      </Card>
    );
  }

  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (bulk) {
          e.preventDefault();
          void sendBulk();
        }
      }}
      className="space-y-4"
    >
      {defaults.replyToEmailId && <input type="hidden" name="replyToEmailId" value={defaults.replyToEmailId} />}
      {defaults.quotedHtml && <input type="hidden" name="quotedHtml" value={defaults.quotedHtml} />}
      <input type="hidden" name="html" value={html} />
      <input type="hidden" name="signatureId" value={signatureId} />

      {allowBulk && (
        <div className="inline-flex rounded-lg border border-border bg-surface p-0.5 text-sm" role="tablist">
          {(["single", "bulk"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              disabled={busy}
              onClick={() => setMode(m)}
              className={cn("inline-flex h-8 items-center gap-2 rounded-md px-3", mode === m ? "bg-surface-2 font-medium text-fg" : "text-muted hover:text-fg")}
            >
              {m === "single" ? <Send className="size-3.5" /> : <Users className="size-3.5" />}
              {m === "single" ? "Single" : "Bulk from CSV"}
            </button>
          ))}
        </div>
      )}

      {quota.level !== "ok" && (
        <div
          className={cn(
            "rounded-lg px-4 py-3 text-sm",
            quota.allowed ? "bg-amber-500/10 text-amber-700 dark:text-amber-300" : "bg-danger/10 text-danger",
          )}
        >
          {quota.allowed
            ? `Heads up: ${quota.remainingToday} sends left today, ${quota.remainingMonth} this month (free tier).`
            : quota.reason}
        </div>
      )}

      <Card className="divide-y divide-border">
        <Row label="From">
          <select name="identityId" value={identityId} onChange={(e) => changeIdentity(e.target.value)} className="w-full min-w-0 bg-transparent text-sm outline-none">
            {identities.map((i) => (
              <option key={i.id} value={i.id}>
                {i.label}
              </option>
            ))}
          </select>
        </Row>
        {bulk ? (
          <BulkCsvPanel csv={csv} onChange={setCsv} onInsertTag={insertTag} baseTags={Object.keys(baseVars)} disabled={busy} />
        ) : (
          <>
            <Row label="To">
              <input name="to" value={to} onChange={(e) => setTo(e.target.value)} required placeholder="name@example.com, …" className="w-full min-w-0 bg-transparent text-sm outline-none" />
              {!showCc && (
                <button type="button" onClick={() => setShowCc(true)} className="text-xs text-muted hover:text-fg">
                  Cc/Bcc
                </button>
              )}
            </Row>
            {showCc && (
              <>
                <Row label="Cc">
                  <input name="cc" defaultValue={defaults.cc} className="w-full min-w-0 bg-transparent text-sm outline-none" />
                </Row>
                <Row label="Bcc">
                  <input name="bcc" className="w-full min-w-0 bg-transparent text-sm outline-none" />
                </Row>
              </>
            )}
          </>
        )}
        <Row label="Subject">
          <input
            ref={subjectRef}
            name="subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            onFocus={() => (lastField.current = "subject")}
            placeholder={bulk ? "Hi {{first_name|there}}, …" : undefined}
            className="w-full min-w-0 bg-transparent text-sm outline-none"
          />
        </Row>
        <div>
          <Toolbar editor={editor} />
          <EditorContent editor={editor} className="text-sm" />
        </div>
        <SignatureRow signatures={signatures} value={signatureId} onChange={setSignatureId} preview={signaturePreview} />
        {defaults.quotedHtml && (
          <div className="px-4 py-2">
            <button type="button" onClick={() => setShowQuote((v) => !v)} className="inline-flex items-center gap-1 rounded bg-surface-2 px-2 text-muted hover:text-fg" aria-label={showQuote ? "Hide quoted text" : "Show quoted text"} title={showQuote ? "Hide quoted text" : "Show quoted text"}>
              <MoreHorizontal className="size-4" />
            </button>
            {showQuote && (
              <div className="mt-2">
                <EmailFrame html={defaults.quotedHtml} text={null} />
              </div>
            )}
          </div>
        )}
      </Card>

      {bulk && unknownTags.length > 0 && (
        <p className="text-xs text-amber-700 dark:text-amber-300">
          {unknownTags.map((t) => `{{${t}}}`).join(", ")} {unknownTags.length === 1 ? "isn't a CSV column" : "aren't CSV columns"} and will be blank. Add a fallback like {"{{"}
          {unknownTags[0]}|friend{"}}"}.
        </p>
      )}

      {bulk && csv && recipients.length > 0 && !run && <BulkPreview recipients={csv.list.recipients} subject={subject} render={(vars) => render(vars, true)} baseVars={baseVars} />}

      <input
        ref={fileInput}
        type="file"
        name="attachments"
        multiple
        className="hidden"
        onChange={(e) => syncFiles([...files, ...Array.from(e.target.files ?? [])])}
      />
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {files.map((f, i) => (
            <span key={`${f.name}-${i}`} className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-xs">
              <Paperclip className="size-3.5 text-muted" />
              <span className="max-w-48 truncate">{f.name}</span>
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => syncFiles(files.filter((_, j) => j !== i))}>
                <X className="size-3.5 text-muted hover:text-fg" />
              </button>
            </span>
          ))}
          <span className={cn("self-center text-xs", tooBig ? "text-danger" : "text-muted")}>
            {totalMb.toFixed(1)} / {maxAttachmentMb} MB
          </span>
        </div>
      )}
      {bulk && files.length > 0 && (
        <p className="text-xs text-muted">With attachments each email is sent on its own (about 8 a second) instead of in one batch call.</p>
      )}

      {run && <BulkProgress run={run} onStop={() => (stopRef.current = true)} onDone={() => router.push("/sent")} onReset={() => setRun(null)} />}

      {!bulk && state?.error && <p className="text-sm text-danger">{state.error}</p>}
      {overQuota && (
        <p className="text-sm text-danger">
          The CSV has {recipients.length} recipients but only {quota.remainingToday} sends are left today. Trim the list or send the rest tomorrow.
        </p>
      )}

      <div className="flex items-center justify-between gap-2">
        <button type="button" disabled={busy} onClick={() => fileInput.current?.click()} className={buttonStyles.secondary}>
          <Paperclip className="size-4" /> Attach
        </button>
        {bulk ? (
          <button type="submit" disabled={busy || !quota.allowed || tooBig || !recipients.length || overQuota || !!run} className={buttonStyles.primary}>
            <Users className="size-4" /> {run?.running ? `Sending ${run.done}/${run.total}…` : `Send to ${recipients.length || 0}`}
          </button>
        ) : (
          <button type="submit" disabled={pending || !quota.allowed || tooBig} className={buttonStyles.primary}>
            <Send className="size-4" /> {pending ? "Sending…" : "Send"}
          </button>
        )}
      </div>
    </form>
  );
}

function BulkPreview({ recipients, subject, render, baseVars }: { recipients: CsvList["recipients"]; subject: string; render: (vars: MergeVars) => string; baseVars: MergeVars }) {
  const [i, setI] = useState(0);
  const idx = Math.min(i, recipients.length - 1);
  const r = recipients[idx];
  const vars: MergeVars = { ...baseVars, ...recipientVars(r.email), ...r.vars, email: r.email };
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5 text-xs">
        <span className="font-medium">Preview</span>
        <div className="flex items-center gap-1">
          <button type="button" className={buttonStyles.ghost} disabled={idx === 0} onClick={() => setI(idx - 1)} aria-label="Previous recipient">
            ‹
          </button>
          <span className="tabular-nums text-muted">
            {idx + 1} / {recipients.length}
          </span>
          <button type="button" className={buttonStyles.ghost} disabled={idx >= recipients.length - 1} onClick={() => setI(idx + 1)} aria-label="Next recipient">
            ›
          </button>
        </div>
      </div>
      <div className="space-y-1 border-b border-border px-4 py-2.5 text-sm">
        <p className="truncate">
          <span className="text-muted">To </span>
          {r.email}
        </p>
        <p className="truncate">
          <span className="text-muted">Subject </span>
          {fillTemplate(subject, vars, { html: false }) || "(no subject)"}
        </p>
      </div>
      <div className="p-4">
        <EmailFrame html={render(vars)} text={null} />
      </div>
    </Card>
  );
}

function SignatureRow({ signatures, value, onChange, preview }: { signatures: SignatureConfig; value: string; onChange: (id: string) => void; preview: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="px-4 py-2.5">
      <div className="flex flex-wrap items-center gap-3">
        <span className="w-14 shrink-0 text-xs text-muted">Signature</span>
        {signatures.items.length ? (
          <select value={value} onChange={(e) => onChange(e.target.value)} className="min-w-0 bg-transparent text-sm outline-none" aria-label="Signature">
            <option value="">No signature</option>
            {signatures.items.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-xs text-muted">None yet.</span>
        )}
        {value && preview && (
          <button type="button" onClick={() => setOpen((v) => !v)} className="inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
            {open ? "Hide" : "Preview"} <ChevronDown className={cn("size-3 transition-transform", open && "rotate-180")} />
          </button>
        )}
        <Link href="/settings#signatures" className="ml-auto text-xs text-accent hover:underline">
          {signatures.items.length ? "Manage" : "Create a signature"}
        </Link>
      </div>
      {open && value && preview && (
        <div className="mt-2">
          <EmailFrame html={preview} text={null} />
        </div>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex items-center gap-3 px-4 py-2.5">
      <span className="w-14 shrink-0 text-xs text-muted">{label}</span>
      {children}
    </label>
  );
}

function Toolbar({ editor }: { editor: Editor | null }) {
  if (!editor) return <div className="h-10 border-b border-border" />;
  const btn = (active: boolean) => cn(buttonStyles.ghost, "h-8 w-8 p-0", active && "bg-surface-2 text-fg");
  return (
    <div className="flex gap-1 border-b border-border px-2 py-1">
      <button type="button" aria-label="Bold" className={btn(editor.isActive("bold"))} onClick={() => editor.chain().focus().toggleBold().run()}>
        <Bold className="size-4" />
      </button>
      <button type="button" aria-label="Italic" className={btn(editor.isActive("italic"))} onClick={() => editor.chain().focus().toggleItalic().run()}>
        <Italic className="size-4" />
      </button>
      <button
        type="button"
        aria-label="Link"
        className={btn(editor.isActive("link"))}
        onClick={() => {
          const prev = editor.getAttributes("link").href as string | undefined;
          const url = prompt("Link URL", prev ?? "https://");
          if (url === null) return;
          if (!url) editor.chain().focus().unsetLink().run();
          else editor.chain().focus().extendMarkRange("link").setLink({ href: url }).run();
        }}
      >
        <Link2 className="size-4" />
      </button>
      <button type="button" aria-label="Bullet list" className={btn(editor.isActive("bulletList"))} onClick={() => editor.chain().focus().toggleBulletList().run()}>
        <List className="size-4" />
      </button>
      <button type="button" aria-label="Numbered list" className={btn(editor.isActive("orderedList"))} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
        <ListOrdered className="size-4" />
      </button>
      <button type="button" aria-label="Quote" className={btn(editor.isActive("blockquote"))} onClick={() => editor.chain().focus().toggleBlockquote().run()}>
        <Quote className="size-4" />
      </button>
    </div>
  );
}
