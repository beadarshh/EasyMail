import "server-only";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { after } from "next/server";
import { attachments as attachmentsTable, emails } from "@/db/schema";
import { env, storageEnabled } from "@/lib/env";
import { formatAddress, parseAddress } from "@/lib/mail-utils";
import { assembleHtml, BULK_CHUNK, fillTemplate, htmlToText, recipientVars, senderVars, type BulkRecipient, type MergeVars } from "@/lib/merge";
import { resend, throttled } from "@/lib/resend";
import { signatureFor } from "@/lib/signature";
import { logActivity } from "./activity.service";
import { getEmail } from "./mail.service";
import { getSendingIdentity } from "./project.service";
import { canSend, recordSent } from "./quota.service";
import { touchContact } from "./settings.service";
import { getSignatures } from "./signature.service";
import { uploadAttachment } from "./storage.service";
import { db } from "./supabase";

export type SendInput = {
  identityId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  /** Plain-text body. Derived from the HTML when left out or when a signature/quote is added. */
  text?: string;
  replyToEmailId?: string;
  /** Where replies go (e.g. the visitor who filled in a contact form). */
  replyTo?: string;
  /** "auto" = the From address's signature, null/undefined = none, otherwise a signature id. */
  signatureId?: string | null;
  /** The quoted original of a reply/forward, appended under the signature. */
  quotedHtml?: string;
  files: File[];
  /** Admin username, for the activity log. */
  actor?: string;
};

export type SendResult = { error: string } | { threadId: string; emailId: string };

type FileData = { file: File; buffer: Buffer };
type SendingIdentity = NonNullable<Awaited<ReturnType<typeof getSendingIdentity>>>;

const readFiles = (files: File[]) => Promise.all(files.map(async (file) => ({ file, buffer: Buffer.from(await file.arrayBuffer()) })));

async function loadSignatureHtml(identityId: string, signatureId: string | null | undefined) {
  if (!signatureId) return "";
  const cfg = await getSignatures().catch(() => null);
  if (!cfg) return "";
  const sig = signatureId === "auto" ? signatureFor(cfg, identityId) : cfg.items.find((s) => s.id === signatureId);
  return sig?.html ?? "";
}

function tagsFor(sender: SendingIdentity, extra: Record<string, string> = {}) {
  return { app: "easymail", ...(sender.projectSlug ? { project: sender.projectSlug } : {}), ...extra };
}

const asResendTags = (t: Record<string, string>) => Object.entries(t).map(([name, value]) => ({ name, value }));

/**
 * Bookkeeping that the sender doesn't need to wait for: quota counter, contacts, archiving the
 * attachment bytes and the activity log. Runs after the response is sent.
 */
function finishInBackground(opts: {
  count: number;
  addresses: string[];
  files: FileData[];
  /** For each file (same order), the attachment rows that should point at its archived copy. */
  attachmentRowIds: string[][];
  storagePrefix: string;
  activity: Parameters<typeof logActivity>[0];
}) {
  after(async () => {
    const now = new Date();
    const unique = [...new Map(opts.addresses.map((a) => parseAddress(a)).map((p) => [p.address.toLowerCase(), p])).values()];
    const results = await Promise.allSettled([
      recordSent(opts.count, now),
      ...unique.map((p) => touchContact(p.address, p.name, "sent", now)),
      ...opts.files.map(async ({ file, buffer }, i) => {
        if (!env().ARCHIVE_ATTACHMENTS || !storageEnabled() || !opts.attachmentRowIds[i]?.length) return;
        const ab = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
        const path = await uploadAttachment(
          `${opts.storagePrefix}/${randomUUID()}-${file.name.replace(/[^\w.\-]+/g, "_")}`,
          ab,
          file.type || "application/octet-stream",
        );
        await db().update(attachmentsTable).set({ storagePath: path }).where(inArray(attachmentsTable.id, opts.attachmentRowIds[i]));
      }),
    ]);
    for (const r of results) if (r.status === "rejected") console.error("[send] background step failed", r.reason);
    await logActivity(opts.activity);
  });
}

/** Records attachment metadata for each sent email; returns, per file, the new row ids. */
async function insertAttachmentRows(emailIds: string[], files: FileData[]): Promise<string[][]> {
  if (!files.length || !emailIds.length) return files.map(() => []);
  const rows = await db()
    .insert(attachmentsTable)
    .values(
      emailIds.flatMap((emailId) =>
        files.map(({ file }) => ({ emailId, filename: file.name, contentType: file.type || "application/octet-stream", size: file.size })),
      ),
    )
    .returning({ id: attachmentsTable.id });
  return files.map((_, i) => rows.filter((_, j) => j % files.length === i).map((r) => r.id));
}

/** Quota check → Resend → store in Postgres → (after the response) contacts, archive, activity log. */
export async function sendMail(input: SendInput): Promise<SendResult> {
  const totalBytes = input.files.reduce((a, f) => a + f.size, 0);
  const maxMb = env().MAX_ATTACHMENT_MB;
  if (totalBytes > maxMb * 1024 * 1024) return { error: `Attachments exceed ${maxMb} MB in total` };

  // Every lookup the send needs, in one parallel round trip.
  const [quota, sender, parent, fileData, signatureHtml] = await Promise.all([
    canSend(1),
    getSendingIdentity(input.identityId),
    input.replyToEmailId ? getEmail(input.replyToEmailId) : null,
    readFiles(input.files),
    loadSignatureHtml(input.identityId, input.signatureId),
  ]);
  if (!quota.allowed) return { error: quota.reason ?? "Daily or monthly send limit reached" };
  if (!sender?.identity.canSend) return { error: "That From address can't send" };
  const identity = sender.identity;

  // Threading: continue the parent's conversation in both EasyMail and the recipient's client.
  let threadId: string = randomUUID();
  let inReplyTo: string | null = null;
  let references: string[] = [];
  const headers: Record<string, string> = {};
  if (parent) {
    threadId = parent.threadId;
    if (parent.messageId) {
      inReplyTo = parent.messageId;
      references = [...parent.references, parent.messageId].slice(-20);
      headers["In-Reply-To"] = inReplyTo;
      headers["References"] = references.join(" ");
    }
  }

  const vars: MergeVars = {
    ...senderVars({ name: identity.displayName, address: identity.address, project: sender.projectName }),
    ...recipientVars(input.to[0] ?? ""),
  };
  const signature = signatureHtml ? fillTemplate(signatureHtml, vars, { html: true }) : "";
  const html = signature || input.quotedHtml ? assembleHtml(input.html, signature, input.quotedHtml) : input.html;
  const text = signature || input.quotedHtml || !input.text ? htmlToText(html) : input.text;
  const subject = input.subject || "(no subject)";
  const tags = tagsFor(sender);

  const { data, error } = await throttled(() =>
    resend().emails.send(
      {
        from: formatAddress(identity.displayName, identity.address),
        to: input.to,
        cc: input.cc.length ? input.cc : undefined,
        bcc: input.bcc.length ? input.bcc : undefined,
        replyTo: input.replyTo,
        subject,
        html,
        text,
        headers: Object.keys(headers).length ? headers : undefined,
        tags: asResendTags(tags),
        attachments: fileData.length
          ? fileData.map(({ file, buffer }) => ({ filename: file.name, content: buffer, contentType: file.type || undefined }))
          : undefined,
      },
      { idempotencyKey: `easymail-${randomUUID()}` },
    ),
  );
  if (error || !data) return { error: `Resend rejected the email: ${error?.message ?? "unknown error"}` };

  // Resend has accepted it. Store the row now (the thread page opens next), defer everything else.
  const emailId = randomUUID();
  await db().insert(emails).values({
    id: emailId,
    resendId: data.id,
    direction: "outbound",
    source: "easymail",
    projectId: identity.projectId,
    identityId: identity.id,
    fromAddress: identity.address,
    fromName: identity.displayName,
    to: input.to,
    cc: input.cc,
    bcc: input.bcc,
    replyTo: input.replyTo ? [input.replyTo] : [],
    subject,
    text,
    html,
    inReplyTo,
    references,
    threadId,
    status: "queued",
    isRead: true,
    tags,
    sentAt: new Date(),
  });
  const attachmentRowIds = await insertAttachmentRows([emailId], fileData);

  finishInBackground({
    count: 1,
    addresses: [...input.to, ...input.cc, ...input.bcc],
    files: fileData,
    attachmentRowIds,
    storagePrefix: emailId,
    activity: {
      type: "email.sent",
      title: `Sent "${subject}" to ${input.to[0]}${input.to.length > 1 ? ` +${input.to.length - 1}` : ""}`,
      actor: input.actor,
      emailId,
      threadId,
      projectId: identity.projectId,
    },
  });
  return { threadId, emailId };
}

// ─── Bulk (CSV) ─────────────────────────────────────────────────────────

export type BulkInput = {
  identityId: string;
  subject: string;
  html: string;
  signatureId?: string | null;
  recipients: BulkRecipient[];
  files: File[];
  /** Same id for every chunk of one bulk send, so its emails can be found together. */
  batchId: string;
  actor?: string;
};

export type BulkResult =
  | { error: string }
  | { sent: number; failed: { email: string; error: string }[] };

/**
 * Sends one personalised email per recipient. Without attachments the whole chunk goes out in a
 * single Resend batch call; with attachments (which the batch endpoint doesn't support) each email
 * is sent on its own, spaced to stay under the rate limit.
 */
export async function sendBulk(input: BulkInput): Promise<BulkResult> {
  const list = input.recipients.slice(0, BULK_CHUNK);
  if (!list.length) return { sent: 0, failed: [] };
  const totalBytes = input.files.reduce((a, f) => a + f.size, 0);
  const maxMb = env().MAX_ATTACHMENT_MB;
  if (totalBytes > maxMb * 1024 * 1024) return { error: `Attachments exceed ${maxMb} MB in total` };

  const [quota, sender, fileData, signatureHtml] = await Promise.all([
    canSend(list.length),
    getSendingIdentity(input.identityId),
    readFiles(input.files),
    loadSignatureHtml(input.identityId, input.signatureId),
  ]);
  if (!quota.allowed) return { error: quota.reason ?? "Daily or monthly send limit reached" };
  if (!sender?.identity.canSend) return { error: "That From address can't send" };
  const identity = sender.identity;

  const from = formatAddress(identity.displayName, identity.address);
  const base = senderVars({ name: identity.displayName, address: identity.address, project: sender.projectName });
  const tags = tagsFor(sender, { bulk: input.batchId.replace(/[^\w-]/g, "").slice(0, 64) });

  const messages = list.map((r) => {
    const vars: MergeVars = { ...base, ...recipientVars(r.email), ...r.vars, email: r.email };
    const body = fillTemplate(input.html, vars, { html: true });
    const signature = signatureHtml ? fillTemplate(signatureHtml, vars, { html: true }) : "";
    const html = assembleHtml(body, signature);
    return { to: r.email, subject: fillTemplate(input.subject, vars, { html: false }).trim() || "(no subject)", html, text: htmlToText(html) };
  });

  const results: ({ id: string } | { error: string })[] = [];
  if (!fileData.length) {
    const { data, error } = await throttled(() =>
      resend().batch.send(
        messages.map((m) => ({ from, to: [m.to], subject: m.subject, html: m.html, text: m.text, tags: asResendTags(tags) })),
        { idempotencyKey: `easymail-bulk-${randomUUID()}` },
      ),
    );
    if (error || !data) return { error: `Resend rejected the batch: ${error?.message ?? "unknown error"}` };
    messages.forEach((_, i) => results.push(data.data[i] ? { id: data.data[i].id } : { error: "No id returned" }));
  } else {
    const attachments = fileData.map(({ file, buffer }) => ({ filename: file.name, content: buffer, contentType: file.type || undefined }));
    // throttled() spaces the calls; running them together lets the waits overlap with the requests.
    const sent = await Promise.all(
      messages.map((m) =>
        throttled(() =>
          resend().emails.send(
            { from, to: [m.to], subject: m.subject, html: m.html, text: m.text, tags: asResendTags(tags), attachments },
            { idempotencyKey: `easymail-${randomUUID()}` },
          ),
        ).catch((err: Error) => ({ data: null, error: { message: err.message } })),
      ),
    );
    for (const r of sent) results.push(r.data ? { id: r.data.id } : { error: r.error?.message ?? "unknown error" });
  }

  const now = new Date();
  const ok = messages.flatMap((m, i) => {
    const r = results[i];
    return "id" in r ? [{ m, resendId: r.id, id: randomUUID(), threadId: randomUUID() }] : [];
  });
  const failed = messages.flatMap((m, i) => {
    const r = results[i];
    return "error" in r ? [{ email: m.to, error: r.error }] : [];
  });

  if (ok.length) {
    await db()
      .insert(emails)
      .values(
        ok.map(({ m, resendId, id, threadId }) => ({
          id,
          resendId,
          direction: "outbound" as const,
          source: "easymail" as const,
          projectId: identity.projectId,
          identityId: identity.id,
          fromAddress: identity.address,
          fromName: identity.displayName,
          to: [m.to],
          subject: m.subject,
          text: m.text,
          html: m.html,
          threadId,
          status: "queued",
          isRead: true,
          tags,
          sentAt: now,
        })),
      );
    const attachmentRowIds = await insertAttachmentRows(
      ok.map((o) => o.id),
      fileData,
    );
    finishInBackground({
      count: ok.length,
      addresses: ok.map((o) => o.m.to),
      files: fileData,
      attachmentRowIds,
      storagePrefix: `bulk-${input.batchId}`,
      activity: {
        type: "email.sent",
        title: `Bulk sent "${input.subject || "(no subject)"}" to ${ok.length} recipient${ok.length === 1 ? "" : "s"}`,
        actor: input.actor,
        emailId: ok[0].id,
        threadId: ok[0].threadId,
        projectId: identity.projectId,
        meta: { bulk: input.batchId, count: ok.length, failed: failed.length },
      },
    });
  }
  return { sent: ok.length, failed };
}
