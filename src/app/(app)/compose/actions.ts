"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { isValidEmail, splitAddressList } from "@/lib/mail-utils";
import { BULK_CHUNK } from "@/lib/merge";
import { sendBulk, sendMail, type BulkResult } from "@/services/send.service";

export type SendState = { error?: string } | undefined;

const signatureId = z.string().max(64).nullable().optional();

const schema = z.object({
  identityId: z.string().uuid({ message: "Choose a From address" }),
  to: z.array(z.string()).min(1, "Add at least one recipient").max(50),
  cc: z.array(z.string()).max(50),
  bcc: z.array(z.string()).max(50),
  subject: z.string().trim().max(998),
  html: z.string().max(2_000_000),
  quotedHtml: z.string().max(2_000_000).optional(),
  signatureId,
  replyToEmailId: z.string().uuid().optional(),
});

const attachedFiles = (formData: FormData) => formData.getAll("attachments").filter((f): f is File => f instanceof File && f.size > 0);

export async function sendEmail(_prev: SendState, formData: FormData): Promise<SendState> {
  const me = await requireSession();

  const parsed = schema.safeParse({
    identityId: formData.get("identityId"),
    to: splitAddressList(String(formData.get("to") ?? "")),
    cc: splitAddressList(String(formData.get("cc") ?? "")),
    bcc: splitAddressList(String(formData.get("bcc") ?? "")),
    subject: String(formData.get("subject") ?? ""),
    html: String(formData.get("html") ?? ""),
    quotedHtml: String(formData.get("quotedHtml") ?? "") || undefined,
    signatureId: String(formData.get("signatureId") ?? "") || null,
    replyToEmailId: formData.get("replyToEmailId") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid form" };
  const input = parsed.data;

  const bad = [...input.to, ...input.cc, ...input.bcc].find((a) => !isValidEmail(a));
  if (bad) return { error: `Invalid address: ${bad}` };

  const result = await sendMail({ ...input, files: attachedFiles(formData), actor: me.username });
  if ("error" in result) return { error: result.error };
  redirect(`/thread/${result.threadId}#${result.emailId}`);
}

const bulkSchema = z.object({
  identityId: z.string().uuid({ message: "Choose a From address" }),
  subject: z.string().trim().max(998),
  html: z.string().max(2_000_000),
  signatureId,
  batchId: z.string().uuid(),
  recipients: z
    .array(z.object({ email: z.string().max(320), vars: z.record(z.string().max(200), z.string().max(5000)) }))
    .min(1)
    .max(BULK_CHUNK),
});

/** One chunk of a CSV bulk send. The browser calls this repeatedly and shows progress. */
export async function sendBulkChunk(formData: FormData): Promise<BulkResult> {
  const me = await requireSession();
  let payload: unknown;
  try {
    payload = JSON.parse(String(formData.get("payload") ?? ""));
  } catch {
    return { error: "Invalid request" };
  }
  const parsed = bulkSchema.safeParse(payload);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid request" };
  const bad = parsed.data.recipients.find((r) => !isValidEmail(r.email));
  if (bad) return { error: `Invalid address: ${bad.email}` };

  return sendBulk({ ...parsed.data, files: attachedFiles(formData), actor: me.username });
}
