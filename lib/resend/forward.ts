import "server-only";

import { and, asc, eq, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { hostedAttachments, hostedMessages } from "@/lib/db/schema";
import { MailError } from "@/lib/mail/errors";
import type { ComposeAttachment, ComposeInput } from "@/lib/mail/types";
import { sanitizeEmailHtml } from "@/lib/render/sanitize";
import { htmlToPlainText } from "./reply-content";

/** Base64 adds a third, and Resend accepts at most 40 MB per message. */
const MAX_TOTAL = 25 * 1024 * 1024;
/** https://resend.com/docs/dashboard/emails/embed-inline-images */
const MAX_CONTENT_ID = 127;

export type OutgoingAttachment = ComposeAttachment & {
  contentId?: string;
  inline?: boolean;
};

type StoredAddress = { name?: string; email?: string };

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function preformatted(value: string) {
  return `<div style="white-space:pre-wrap">${escapeHtml(value)}</div>`;
}

function addressLine(value: unknown) {
  const list = (Array.isArray(value) ? value : [value]) as StoredAddress[];
  return list
    .filter((address) => address?.email)
    .map(({ name, email }) => (name ? `${name} <${email}>` : email))
    .join(", ");
}

/**
 * The body and attachments of a forward: what the user wrote, then the original
 * message. It is the same every time, so a retried forward is not sent twice.
 */
export async function buildForward(
  userId: string,
  messageId: string,
  input: Pick<ComposeInput, "text" | "html" | "attachments">,
) {
  const database = getDb();
  const [original] = await database
    .select()
    .from(hostedMessages)
    .where(
      and(
        eq(hostedMessages.userId, userId),
        eq(hostedMessages.id, messageId),
        ne(hostedMessages.folder, "drafts"),
      ),
    );
  if (!original) throw new MailError("The message you are forwarding was not found.");

  const added = input.attachments ?? [];
  const owned = eq(hostedAttachments.messageId, original.id);
  // Check the size before loading any file into memory.
  const [{ bytes }] = await database
    .select({
      bytes: sql<number>`coalesce(sum(length(rtrim(${hostedAttachments.content}, '=')) * 3 / 4), 0)::int`,
    })
    .from(hostedAttachments)
    .where(owned);
  if (bytes + added.reduce((total, file) => total + file.size, 0) > MAX_TOTAL) {
    throw new MailError(
      added.length
        ? "Your files and the forwarded attachments are larger than 25 MB together. Remove a file and try again."
        : "The forwarded attachments are larger than 25 MB together, so this message can’t be forwarded.",
    );
  }
  const files = await database
    .select()
    .from(hostedAttachments)
    .where(owned)
    .orderBy(asc(hostedAttachments.id));

  const originalHtml = original.html ?? "";
  const cidReference = /\bcid:([^\s"'<>),]+)/gi;
  const referencedIds = new Set(
    Array.from(originalHtml.matchAll(cidReference), ([, cid]) => cid),
  );
  const replacements = new Map<string, string>();
  const copied = files.map((file, index): OutgoingAttachment => {
    const contentId = file.contentId?.replace(/^<|>$/g, "");
    const references = contentId
      ? [contentId, encodeURIComponent(contentId)].filter((value) => referencedIds.has(value))
      : [];
    const base = {
      filename: file.filename,
      mimeType: file.mimeType,
      size: Buffer.byteLength(file.content, "base64"),
      data: file.content,
    };
    // Resend sends anything with a content id inline, which can hide it. Some
    // clients add ids to ordinary files, so keep only ids the body displays.
    if (!contentId || !references.length) return base;
    if (contentId.length <= MAX_CONTENT_ID) return { ...base, contentId, inline: true };
    const shortId = `forwarded-${index}`;
    for (const reference of references) replacements.set(reference, shortId);
    return { ...base, contentId: shortId, inline: true };
  });

  const header = [
    ["From", addressLine(original.from)],
    ["Date", original.receivedAt.toUTCString()],
    ["Subject", original.subject],
    ["To", addressLine(original.to)],
    ["Cc", addressLine(original.cc)],
  ].filter(([, value]) => value);
  const marker = "---------- Forwarded message ---------";

  const text = [
    input.text.trimEnd(),
    [marker, ...header.map(([label, value]) => `${label}: ${value}`)].join("\n"),
    original.text?.trim() ? original.text : htmlToPlainText(originalHtml),
  ]
    .filter(Boolean)
    .join("\n\n");
  // Sanitize the assembled document, so nothing in the original can escape.
  const html =
    input.html || original.html
      ? sanitizeEmailHtml(
          [
            input.html ?? preformatted(input.text),
            `<br><div>${[marker, ...header.map(([label, value]) => `<b>${label}:</b> ${escapeHtml(value)}`)].join("<br>")}</div><br>`,
            originalHtml.replace(cidReference, (match, cid: string) =>
              replacements.has(cid) ? `cid:${replacements.get(cid)}` : match,
            ) || preformatted(original.text ?? ""),
          ].join(""),
        ).html
      : undefined;

  const attachments: OutgoingAttachment[] = [...added, ...copied];
  return { text, html, attachments };
}
