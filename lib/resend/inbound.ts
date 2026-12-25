import "server-only";

import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { getDb, retryTransaction } from "@/lib/db";
import { domains, hostedAttachments, hostedMessages } from "@/lib/db/schema";
import { isDemoMode } from "@/lib/env";
import { parseAddress } from "@/lib/mail/addresses";
import { getResend, unwrapResend } from "./client";
import { storable } from "./storable";
import {
  header,
  matchingReplyThreads,
  normalizeMessageId,
  referencedMessageIds,
} from "./threading";
import { recipientDomains } from "./webhook-routing";

type ReceivedData = {
  email_id: string;
  message_id: string;
  to: string[];
  cc?: string[] | null;
  bcc?: string[] | null;
  received_for?: string[];
};

type Resend = Awaited<ReturnType<typeof getResend>>;
type Delivery = { id: string; inserted: boolean };

// One metadata page per request. Bodies, thread matching and file downloads
// are considerably more expensive and need a separate limit.
const PAGE_SIZE = 25;
const MAX_IMPORTS = 4;

/** Sent messages to look up before giving up on an ambiguous reply. */
const MAX_MESSAGE_ID_LOOKUPS = 10;

function providerIdsFor(emailId: string, userId: string) {
  return [emailId, `${emailId}:${userId}`];
}

async function listReceivedAttachments(resend: Resend, emailId: string) {
  const files = [];
  let after: string | undefined;
  for (;;) {
    const page = unwrapResend(
      await resend.emails.receiving.attachments.list({
        emailId,
        limit: 100,
        ...(after ? { after } : {}),
      }),
    );
    files.push(...page.data);
    const last = page.data.at(-1)?.id;
    if (!page.has_more || !last || last === after) return files;
    after = last;
  }
}

/** Only a verified webhook or the owner's own Resend listing can supply data. */
export function ingestReceivedEmail(data: ReceivedData, userId: string): Promise<string>;
export function ingestReceivedEmail(data: ReceivedData, userId: string, recovery: Resend): Promise<Delivery>;
export async function ingestReceivedEmail(data: ReceivedData, userId: string, recovery?: Resend) {
  const delivery = await storeReceivedEmail(data, userId, recovery);
  return recovery ? delivery : delivery.id;
}

/** Process one bounded batch. The cursor follows Resend's newest-first order. */
export async function syncReceivedEmails(userId: string, cursor?: string) {
  if (isDemoMode()) return { imported: 0, checked: 0, more: false };
  const database = getDb();
  const owned = await database
    .select({ name: domains.name })
    .from(domains)
    .where(eq(domains.userId, userId));
  const names = new Set(owned.map(({ name }) => name));
  if (!names.size) return { imported: 0, checked: 0, more: false };
  const resend = await getResend(userId);
  const page = unwrapResend(await resend.emails.receiving.list({
    limit: PAGE_SIZE,
    ...(cursor ? { after: cursor } : {}),
  }));
  // Resend only supports team-wide pagination. Filter metadata before looking
  // up stored copies, counting messages, or requesting any content.
  const ownedItems = page.data.filter((item) =>
    recipientDomains(item).some((name) => names.has(name)),
  );
  const ids = ownedItems.flatMap(({ id }) => providerIdsFor(id, userId));
  const stored = ids.length ? await database
    .select({ id: hostedMessages.providerEmailId })
    .from(hostedMessages)
    .where(and(eq(hostedMessages.userId, userId), inArray(hostedMessages.providerEmailId, ids))) : [];
  const known = new Set(stored.map(({ id }) => id));
  const missing = [];
  let checked = 0;
  for (const item of ownedItems) {
    checked++;
    if (providerIdsFor(item.id, userId).some((id) => known.has(id))) continue;
    missing.push(item);
    if (missing.length === MAX_IMPORTS) break;
  }
  let imported = 0;
  // Restore parents before replies within a batch. On failure, replaying the
  // same cursor skips everything that committed, including concurrent webhooks.
  for (const item of missing.reverse()) {
    const result = await ingestReceivedEmail({ ...item, email_id: item.id }, userId, resend);
    if (result.inserted) imported++;
  }
  // Advance even across a whole page belonging to other accounts.
  const partial = checked < ownedItems.length;
  const next = partial ? ownedItems[checked - 1].id : page.data.at(-1)?.id;
  const more = Boolean(next && next !== cursor && (partial || page.has_more));
  return { imported, checked, more, ...(more ? { cursor: next } : {}) };
}

async function storeReceivedEmail(data: ReceivedData, userId: string, recovery?: Resend) {
  const database = getDb();
  const names = recipientDomains(data);
  if (!names.length) throw new Error("Inbound email has no routable recipient.");
  const owners = await database.select().from(domains).where(and(inArray(domains.name, names), eq(domains.userId, userId)));
  // A message sent to several of the account's domains is stored once.
  const owner = names
    .map((name) => owners.find((item) => item.name === name))
    .find((item) => item !== undefined);
  if (!owner) throw new Error("Inbound domain does not belong to the verified account.");
  // Accounts that share a Resend team receive the same email id. The first copy
  // uses it as is, and any other account's copy adds the account.
  const providerIds = providerIdsFor(data.email_id, userId);
  const ownCopy = and(
    eq(hostedMessages.userId, userId),
    inArray(hostedMessages.providerEmailId, providerIds),
  );
  const [duplicate] = await database.select({ id: hostedMessages.id }).from(hostedMessages).where(ownCopy);
  if (duplicate) return { id: duplicate.id, inserted: false };

  const resend = recovery ?? await getResend(userId);
  const remote = storable(unwrapResend(await resend.emails.receiving.get(data.email_id, { html_format: "cid" })));
  const createdAt = new Date(remote.created_at);
  const receivedAt = Number.isNaN(createdAt.getTime()) ? new Date() : createdAt;
  const parentIds = referencedMessageIds(remote.headers);
  const candidates = await database
    .select({
      id: hostedMessages.id,
      providerEmailId: hostedMessages.providerEmailId,
      direction: hostedMessages.direction,
      threadId: hostedMessages.threadId,
      messageId: hostedMessages.messageId,
      subject: hostedMessages.subject,
      from: hostedMessages.from,
      to: hostedMessages.to,
      cc: hostedMessages.cc,
      bcc: sql`case when ${hostedMessages.direction} = 'outbound' then ${hostedMessages.bcc} end`,
      replyTo: hostedMessages.replyTo,
      // A previous page can already contain a reply to a missing parent.
      references: recovery ? sql<Record<string, string>>`case when ${hostedMessages.receivedAt} >= ${receivedAt.toISOString()}::timestamp
        then (select jsonb_object_agg(key, value) from jsonb_each(${hostedMessages.headers})
              where lower(key) in ('in-reply-to', 'references')) end` : sql`null`,
    })
    .from(hostedMessages)
    // A saved draft of a reply must not capture the conversation's next message.
    .where(and(eq(hostedMessages.userId, userId), ne(hostedMessages.folder, "drafts")))
    .orderBy(desc(hostedMessages.receivedAt));
  const parent = candidates.find(
    (candidate) =>
      candidate.messageId &&
      parentIds.includes(normalizeMessageId(candidate.messageId)),
  );
  const child = recovery && !parent && remote.message_id ? candidates.find((candidate) =>
    candidate.references && referencedMessageIds(candidate.references as Record<string, string>)
      .includes(normalizeMessageId(remote.message_id)),
  ) : undefined;
  const sender = parseAddress(header(remote.headers, "from") || remote.from);
  const from = sender.email.includes("@") ? sender : parseAddress(remote.from);

  // Sending does not return the Message-ID, so a reply to sent mail matches by
  // subject and sender. If that fits several conversations, ask Resend which
  // sent message the reply refers to.
  const replyThread = async () => {
    const threads = matchingReplyThreads(remote.subject ?? "", from.email, candidates);
    if (threads.length < 2) return threads[0];
    if (!parentIds.length) return undefined;
    const unknown = candidates.filter(
      (candidate) =>
        candidate.direction === "outbound" &&
        !candidate.messageId &&
        threads.includes(candidate.threadId),
    );
    for (const candidate of unknown.slice(0, MAX_MESSAGE_ID_LOOKUPS)) {
      const { data: sent } = await resend.emails.get(candidate.providerEmailId);
      if (!sent?.message_id) continue;
      const messageId = storable(sent.message_id);
      await database
        .update(hostedMessages)
        .set({ messageId })
        .where(and(eq(hostedMessages.userId, userId), eq(hostedMessages.id, candidate.id)));
      if (parentIds.includes(normalizeMessageId(messageId))) return candidate.threadId;
    }
    return undefined;
  };
  const id = crypto.randomUUID();
  const threadId = parent?.threadId ?? child?.threadId ?? (await replyThread()) ?? id;
  const attachmentList = remote.attachments.length
    ? storable(await listReceivedAttachments(resend, data.email_id))
    : [];
  const files = await Promise.all(attachmentList.map(async (file) => {
    const response = await fetch(file.download_url);
    if (!response.ok) throw new Error(`Unable to download inbound attachment (${response.status}).`);
    const bytes = Buffer.from(await response.arrayBuffer());
    return {
      id: crypto.randomUUID(), messageId: id, filename: file.filename || "attachment",
      mimeType: file.content_type || "application/octet-stream",
      size: file.size ?? bytes.byteLength, contentId: file.content_id,
      inline: file.content_disposition === "inline",
      content: bytes.toString("base64"),
    };
  }));
  return retryTransaction(() => database.transaction(async (tx) => {
    const thread = and(
      eq(hostedMessages.userId, userId),
      eq(hostedMessages.threadId, threadId),
      ne(hostedMessages.folder, "drafts"),
    );
    const [latest] = await tx
      .select({ folder: hostedMessages.folder, unread: hostedMessages.unread, receivedAt: hostedMessages.receivedAt })
      .from(hostedMessages)
      .where(thread)
      .orderBy(desc(hostedMessages.receivedAt), desc(hostedMessages.id))
      .limit(1)
      .for("update");
    // A delayed or recovered older message inherits the conversation's state.
    // A genuinely new reply revives it in Inbox, unless it was marked as spam.
    const preserve = latest && (
      receivedAt < latest.receivedAt ||
      (recovery && (latest.folder === "spam" || Number.isNaN(createdAt.getTime()) ||
        +receivedAt === +latest.receivedAt))
    );
    const folder = preserve ? latest.folder : latest?.folder === "spam" ? "spam" : "inbox";
    // Insert before touching the thread: a repeated delivery of the same email
    // must not change it after its owner has read or archived it.
    let stored = false;
    for (const providerEmailId of providerIds) {
      const inserted = await tx.insert(hostedMessages).values({
        id, userId, domainId: owner.id, providerEmailId,
        messageId: remote.message_id, threadId, direction: "inbound", folder, unread: preserve ? latest.unread : true,
        from, to: remote.to.map(parseAddress),
        cc: (remote.cc ?? []).map(parseAddress),
        replyTo: (remote.reply_to ?? []).map(parseAddress), subject: remote.subject ?? "",
        text: remote.text, html: remote.html, headers: remote.headers ?? {}, receivedAt,
      }).onConflictDoNothing({ target: hostedMessages.providerEmailId }).returning({ id: hostedMessages.id });
      stored = inserted.length > 0;
      if (stored) break;
      const [existing] = await tx.select({ id: hostedMessages.id }).from(hostedMessages).where(ownCopy);
      // A lost COMMIT response can replay this transaction with our own id.
      if (existing) return { id: existing.id, inserted: existing.id === id };
    }
    if (!stored) throw new Error("Inbound email could not be stored.");
    if (files.length) await tx.insert(hostedAttachments).values(files);
    if (threadId !== id && !preserve) {
      await tx.update(hostedMessages).set({ folder, unread: true }).where(thread);
    }
    return { id, inserted: true };
  }));
}
