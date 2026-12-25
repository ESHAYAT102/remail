import "server-only";

import { and, asc, desc, eq, gt, lte, ne, or, sql } from "drizzle-orm";
import type { CreateEmailOptions } from "resend";
import { getDb, retryTransaction } from "@/lib/db";
import {
  hostedAttachments,
  hostedCollections,
  hostedMessages,
} from "@/lib/db/schema";
import {
  getDomainByName,
  getUserDomain,
  listUserDomains,
  saveUserDomain,
} from "@/lib/data/accounts";
import { describeError } from "@/lib/log-error";
import { parseAddressList } from "@/lib/mail/compose";
import { MailError, UncertainSendError } from "@/lib/mail/errors";
import type { DomainProvider, MailProvider } from "@/lib/mail/provider";
import { parseListUnsubscribe } from "@/lib/mail/reading-links";
import type {
  ComposeInput,
  DnsCheck,
  DnsRecord,
  DomainSetup,
  DraftContext,
  MailAccount,
  MailFolderId,
  Message,
  Thread,
} from "@/lib/mail/types";
import type { SessionUser } from "@/lib/session";
import { getResend, resendErrorStatus, unwrapResend } from "./client";
import { buildForward, type OutgoingAttachment } from "./forward";
import {
  collectionCountsQuery,
  folderCountsQuery,
  threadAttachmentsQuery,
  threadListQuery,
} from "./queries";
import {
  stripHtmlReplyHistory,
  stripPlainTextReplyHistory,
} from "./reply-content";
import { storable } from "./storable";
import { header } from "./threading";

type StoredAddress = { name: string; email: string };
type StoredMessage = Pick<
  typeof hostedMessages.$inferSelect,
  "id" | "threadId" | "folder" | "subject" | "from" | "to" | "cc" | "bcc" | "replyTo" |
  "receivedAt" | "text" | "html" | "unread" | "headers" | "direction"
>;
type StoredAttachment = Omit<typeof hostedAttachments.$inferSelect, "content"> & {
  content: string | null;
};

function addresses(value: unknown): StoredAddress[] {
  return Array.isArray(value) ? (value as StoredAddress[]) : [];
}

/** Where a draft row keeps what it answers. It is never sent as a mail header. */
const DRAFT_CONTEXT = "x-remail-draft";

function draftContext(row: StoredMessage): DraftContext | undefined {
  if (row.folder !== "drafts") return undefined;
  const stored = (row.headers as Record<string, unknown> | null)?.[DRAFT_CONTEXT];
  if (!stored || typeof stored !== "object") return undefined;
  const { inReplyTo, threadId, forwardOf, sendId } = stored as DraftContext;
  return { inReplyTo, threadId, forwardOf, ...(sendId && { sendId }) };
}

/** Removes what the database cannot store, before anything is delivered. */
function storableInput<T extends Pick<ComposeInput, "attachments">>(input: T): T {
  const { attachments, ...fields } = input;
  return {
    ...storable(fields),
    attachments: attachments?.map((file) => ({
      ...file,
      filename: storable(file.filename),
      mimeType: storable(file.mimeType),
    })),
  } as T;
}

/**
 * Sends with a key that stays the same across retries. Reusing a key can never
 * deliver twice, so the outcomes that Resend documents for it are safe to act on:
 * https://resend.com/docs/dashboard/emails/idempotency-keys
 */
async function deliver(
  resend: Awaited<ReturnType<typeof getResend>>,
  message: CreateEmailOptions,
  idempotencyKey: string,
) {
  let payload = message;
  for (let attempt = 1; ; attempt += 1) {
    const result = await resend.emails.send(payload, { idempotencyKey });
    if (result.error?.name === "concurrent_idempotent_requests" && attempt < 5) {
      await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
      continue;
    }
    if (result.error?.name === "invalid_idempotent_request") {
      // The Message-ID of the message being answered may have been learned
      // since the first attempt, which then had no reply headers.
      if (payload.headers) {
        payload = { ...payload, headers: undefined };
        continue;
      }
      throw new UncertainSendError(
        "An earlier attempt may already have been delivered. Check Sent before sending a new copy.",
      );
    }
    if ((!result.error && !result.data?.id) || (result.error && (
      result.error.name === "application_error" ||
      result.error.name === "internal_server_error" ||
      result.error.name === "concurrent_idempotent_requests" ||
      (resendErrorStatus(result.error) ?? 0) >= 500
    ))) {
      throw new UncertainSendError("Delivery could not be confirmed. Retry this message to check without sending another copy.");
    }
    return { id: unwrapResend(result).id, headers: payload.headers };
  }
}

function mapRecord(record: {
  type: string;
  name: string;
  value: string;
  priority?: number;
}): DnsRecord | null {
  if (!["MX", "TXT", "CNAME", "A", "AAAA"].includes(record.type)) return null;
  return {
    type: record.type as DnsRecord["type"],
    host: record.name,
    value: record.value.replace(/^"|"$/g, ""),
    priority: record.priority,
  };
}

function domainSetup(
  domain: {
    id: string;
    name: string;
    status: string;
    records: Array<{
      type: string;
      name: string;
      value: string;
      priority?: number;
      status: string;
    }>;
  },
  mailbox?: string,
): DomainSetup {
  const pairs = domain.records.flatMap((item) => {
    const record = mapRecord(item);
    return record ? [{ record, providerStatus: item.status }] : [];
  });
  const checks: DnsCheck[] = pairs.map(({ record, providerStatus }) => ({
    ...record,
    ok: providerStatus === "verified",
  }));
  const okCount = checks.filter((check) => check.ok).length;
  return {
    id: domain.id,
    name: domain.name,
    status:
      domain.status === "verified"
        ? "ok"
        : okCount > 0 || domain.status.startsWith("partially_")
          ? "partial"
          : "pending",
    records: pairs.map(({ record }) => record),
    checks,
    mailbox,
    lastCheckedAt: new Date().toISOString(),
  };
}

function folderFor(row: StoredMessage): MailFolderId {
  return row.folder as MailFolderId;
}

function toMessage(
  row: StoredMessage,
  attachments: StoredAttachment[],
): Message {
  const draft = row.folder === "drafts";
  const text = draft ? row.text ?? undefined : stripPlainTextReplyHistory(row.text);
  return {
    id: row.id,
    threadId: row.threadId,
    from: row.from as StoredAddress,
    to: addresses(row.to),
    cc: addresses(row.cc),
    bcc: row.direction === "outbound" ? addresses(row.bcc) : undefined,
    sentByUser: row.direction === "outbound",
    replyTo: addresses(row.replyTo),
    unsubscribe: row.direction === "inbound" && row.folder !== "drafts"
      ? parseListUnsubscribe(header(row.headers as Record<string, unknown>, "list-unsubscribe"))
      : undefined,
    date: row.receivedAt.toISOString(),
    subject: row.subject,
    snippet: (text ?? "")
      .replace(/\s+/g, " ")
      .slice(0, 180),
    text,
    html: draft ? row.html ?? undefined : stripHtmlReplyHistory(row.html),
    attachments: attachments.map((file) => ({
      id: file.id,
      filename: file.filename,
      mimeType: file.mimeType,
      size: file.size,
      contentId: file.contentId ?? undefined,
      inline: file.inline,
      content: row.folder === "drafts" ? file.content ?? undefined : undefined,
    })),
    draftContext: draftContext(row),
  };
}

function toThread(rows: StoredMessage[]): Thread {
  const latest = rows.at(-1)!;
  return {
    id: latest.threadId,
    draftId: latest.folder === "drafts" ? latest.id : undefined,
    folder: folderFor(latest),
    subject: latest.subject || "(no subject)",
    from: latest.from as StoredAddress,
    snippet: (stripPlainTextReplyHistory(latest.text) ?? "")
      .replace(/\s+/g, " ")
      .slice(0, 180),
    date: latest.receivedAt.toISOString(),
    unread: rows.some((row) => row.unread),
    hasAttachment: false,
    messageCount: rows.length,
  };
}

export function createResendProvider(
  user: SessionUser,
  mailAccount: MailAccount,
): MailProvider & DomainProvider {
  const database = getDb();
  return {
    account: mailAccount,
    async getMailbox() {
      return { email: mailAccount.email, name: mailAccount.displayName, connector: "hosted" };
    },
    async listThreads(folder, query = {}) {
      const result = await database.execute<{ total: number; unread: number; threads: Thread[] }>(
        threadListQuery(user.id, folder, query),
      );
      const page = result.rows[0];
      const offset = Math.max(0, query.offset ?? 0);
      return { ...page, hasMore: offset + page.threads.length < page.total };
    },
    async getThread(id) {
      const stored = await database
        .select()
        .from(hostedMessages)
        .where(and(eq(hostedMessages.userId, user.id), or(
          and(eq(hostedMessages.id, id), eq(hostedMessages.folder, "drafts")),
          and(eq(hostedMessages.threadId, id), ne(hostedMessages.folder, "drafts")),
        )))
        .orderBy(asc(hostedMessages.receivedAt));
      // A draft has its own thread. If one was ever saved into a conversation,
      // it must not turn that conversation into a composer.
      const draft = stored.find((row) => row.folder === "drafts");
      const rows = draft ? [draft] : stored;
      if (!rows.length) return null;
      // Draft composers need their saved bytes; readers download on demand.
      const { rows: files } = await database.execute<StoredAttachment>(
        threadAttachmentsQuery(user.id, rows.map((row) => row.id)),
      );
      return {
        ...toThread(rows),
        ...(draft && { id: draft.id }),
        hasAttachment: files.length > 0,
        messages: rows.map((row) =>
          toMessage(row, files.filter((file) => file.messageId === row.id)),
        ),
      };
    },
    async getFolderCounts() {
      const { rows } = await database.execute<{ folder: string; unread: number }>(folderCountsQuery(user.id));
      const counts = { inbox: 0, smart: 0, starred: 0, sent: 0, drafts: 0, spam: 0, trash: 0, archived: 0 };
      for (const row of rows) {
        if (Object.hasOwn(counts, row.folder)) counts[row.folder as keyof typeof counts] = row.unread;
      }
      counts.smart = counts.inbox;
      return counts;
    },
    async listCollections() {
      const { rows } = await database.execute<{ id: string; name: string; total: number; unread: number }>(collectionCountsQuery(user.id));
      return rows.map((row) => ({ ...row, kind: "folder" as const }));
    },
    async createCollection(name) {
      const existing = await database
        .select()
        .from(hostedCollections)
        .where(eq(hostedCollections.userId, user.id));
      if (existing.some((folder) => folder.name.localeCompare(name, undefined, { sensitivity: "accent" }) === 0)) {
        throw new MailError("A folder with this name already exists.");
      }
      // The pool repeats a query when its response is lost, so this insert can
      // meet its own row. Only a row under another id is a duplicate name.
      const id = crypto.randomUUID();
      await database
        .insert(hostedCollections)
        .values({ id, userId: user.id, name })
        .onConflictDoNothing();
      const [folder] = await database
        .select()
        .from(hostedCollections)
        .where(and(eq(hostedCollections.userId, user.id), eq(hostedCollections.id, id)));
      if (!folder) throw new MailError("A folder with this name already exists.");
      return { id: folder.id, name: folder.name, kind: "folder" as const, total: 0, unread: 0 };
    },
    async renameCollection(id, name) {
      const existing = await database
        .select()
        .from(hostedCollections)
        .where(eq(hostedCollections.userId, user.id));
      const folder = existing.find((item) => item.id === id);
      if (!folder) throw new MailError("Folder not found.");
      if (existing.some((item) => item.id !== id && item.name.localeCompare(name, undefined, { sensitivity: "accent" }) === 0)) {
        throw new MailError("A folder with this name already exists.");
      }
      await database
        .update(hostedCollections)
        .set({ name })
        .where(and(eq(hostedCollections.userId, user.id), eq(hostedCollections.id, id)));
      return { id, name, kind: "folder" as const };
    },
    async deleteCollection(id) {
      const [folder] = await database
        .select()
        .from(hostedCollections)
        .where(and(eq(hostedCollections.userId, user.id), eq(hostedCollections.id, id)));
      if (!folder) return false;
      await database.transaction(async (tx) => {
        await tx
          .update(hostedMessages)
          .set({ folder: "inbox" })
          .where(and(eq(hostedMessages.userId, user.id), eq(hostedMessages.folder, `collection:${id}`)));
        await tx
          .delete(hostedCollections)
          .where(and(eq(hostedCollections.userId, user.id), eq(hostedCollections.id, id)));
      });
      return true;
    },
    async setThreadCollection(id, collectionId, selected) {
      const [folder] = await database
        .select({ id: hostedCollections.id })
        .from(hostedCollections)
        .where(and(eq(hostedCollections.userId, user.id), eq(hostedCollections.id, collectionId)));
      if (!folder) return false;
      const changed = await database
        .update(hostedMessages)
        .set({ folder: selected ? `collection:${collectionId}` : "inbox" })
        .where(and(eq(hostedMessages.userId, user.id), eq(hostedMessages.threadId, id), ne(hostedMessages.folder, "drafts")))
        .returning({ id: hostedMessages.id });
      return changed.length > 0;
    },
    async getAttachment(id) {
      const [file] = await database
        .select({ file: hostedAttachments, owner: hostedMessages.userId })
        .from(hostedAttachments)
        .innerJoin(hostedMessages, eq(hostedAttachments.messageId, hostedMessages.id))
        .where(and(eq(hostedAttachments.id, id), eq(hostedMessages.userId, user.id)));
      if (!file || file.owner !== user.id) return null;
      return { bytes: Buffer.from(file.file.content, "base64"), mimeType: file.file.mimeType, filename: file.file.filename };
    },
    async setThreadUnread(id, unread, readThrough) {
      const thread = and(
        eq(hostedMessages.userId, user.id),
        eq(hostedMessages.threadId, id),
        ne(hostedMessages.folder, "drafts"),
      );
      const cutoff = !unread ? readThrough : undefined;
      const changed = await database.update(hostedMessages)
        .set({ unread })
        .where(and(thread, cutoff && lte(hostedMessages.receivedAt, cutoff)))
        .returning({ id: hostedMessages.id });
      if (changed.length > 0) return true;
      if (!cutoff) return false;
      // The stale action is a no-op if the only remaining messages are newer.
      const [existing] = await database.select({ id: hostedMessages.id })
        .from(hostedMessages).where(thread).limit(1);
      return Boolean(existing);
    },
    async setThreadStarred() { return false; },
    async archiveThread(id) {
      const changed = await database.update(hostedMessages).set({ folder: "archived" }).where(and(eq(hostedMessages.userId, user.id), eq(hostedMessages.threadId, id), ne(hostedMessages.folder, "drafts"))).returning({ id: hostedMessages.id });
      return changed.length > 0;
    },
    async moveThread(id, destination) {
      const changed = await database.update(hostedMessages).set({ folder: destination }).where(and(eq(hostedMessages.userId, user.id), eq(hostedMessages.threadId, id), ne(hostedMessages.folder, "drafts"))).returning({ id: hostedMessages.id });
      return changed.length > 0;
    },
    async findSentByRequest(sendId) {
      if (!/^[\w-]{1,128}$/.test(sendId)) return null;
      const [message] = await database.select({
        id: hostedMessages.id,
        threadId: hostedMessages.threadId,
        receivedAt: hostedMessages.receivedAt,
      }).from(hostedMessages).where(and(
        eq(hostedMessages.userId, user.id),
        eq(hostedMessages.direction, "outbound"),
        ne(hostedMessages.folder, "drafts"),
        sql`${hostedMessages.headers}->>'remailSendId' = ${sendId}`,
      )).limit(1);
      return message
        ? { id: message.id, threadId: message.threadId, sentAt: message.receivedAt.toISOString() }
        : null;
    },
    async send(rawInput) {
      const input = storableInput(rawInput);
      if (input.sendId !== undefined && !/^[\w-]{1,128}$/.test(input.sendId)) {
        throw new MailError("Invalid send request.");
      }
      const domains = await listUserDomains(user);
      const sender = (input.from ?? mailAccount.email).trim().toLowerCase();
      const owned = domains.find((item) => sender.endsWith(`@${item.name}`));
      if (!owned) throw new MailError("Finish domain setup before sending mail.");
      const localPart = sender.slice(0, -(owned.name.length + 1));
      if (!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(localPart)) {
        throw new MailError("Enter a valid sender address.");
      }
      // A forward starts a new conversation and leaves the original where it is.
      const replyTo = input.forwardOf ? undefined : input.inReplyTo;
      const source = replyTo
        ? (await database.select({
            messageId: hostedMessages.messageId,
            headers: hostedMessages.headers,
            threadId: hostedMessages.threadId,
            receivedAt: hostedMessages.receivedAt,
          }).from(hostedMessages).where(and(eq(hostedMessages.userId, user.id), eq(hostedMessages.id, replyTo), ne(hostedMessages.folder, "drafts"))))[0]
        : undefined;
      const replyHeaders = source?.messageId
        ? { "In-Reply-To": source.messageId, References: [header(source.headers as Record<string, unknown>, "references"), source.messageId].filter(Boolean).join(" ") }
        : undefined;
      const { text, html, attachments } = input.forwardOf
        ? await buildForward(user.id, input.forwardOf, input)
        : { text: input.text, html: input.html, attachments: (input.attachments ?? []) as OutgoingAttachment[] };
      const resend = await getResend(user.id);
      const { id: providerEmailId, headers } = await deliver(resend, {
        from: `${user.name} <${sender}>`,
        to: parseAddressList(input.to).map((item) => item.email),
        cc: parseAddressList(input.cc).map((item) => item.email),
        bcc: parseAddressList(input.bcc).map((item) => item.email),
        subject: input.subject,
        text,
        html,
        headers: replyHeaders,
        attachments: attachments.length
          ? attachments.map((file) => ({
              filename: file.filename,
              content: Buffer.from(file.data, "base64"),
              contentType: file.mimeType || undefined,
              contentId: file.contentId,
            }))
          : undefined,
      }, `${user.id}/${input.sendId ?? crypto.randomUUID()}`);
      const id = crypto.randomUUID();
      const threadId = source?.threadId ?? (input.forwardOf ? undefined : input.threadId) ?? id;
      const sentAt = new Date();
      const record = () => database.transaction(async (tx) => {
        // Remove the draft before touching the thread it may belong to.
        if (input.draftId) {
          await tx
            .delete(hostedMessages)
            .where(
              and(
                eq(hostedMessages.userId, user.id),
                eq(hostedMessages.id, input.draftId),
                eq(hostedMessages.folder, "drafts"),
                input.draftVersion
                  ? eq(hostedMessages.receivedAt, new Date(input.draftVersion))
                  : undefined,
              ),
            );
        }
        const thread = and(eq(hostedMessages.userId, user.id),
          eq(hostedMessages.threadId, threadId), ne(hostedMessages.folder, "drafts"));
        if (source) {
          await tx.select({ id: hostedMessages.id }).from(hostedMessages).where(thread)
            .orderBy(desc(hostedMessages.receivedAt), desc(hostedMessages.id)).limit(1).for("update");
        }
        const [newerInbound] = source
          ? await tx.select({ folder: hostedMessages.folder })
              .from(hostedMessages).where(and(thread, eq(hostedMessages.direction, "inbound"),
                gt(hostedMessages.receivedAt, source.receivedAt)))
              .orderBy(desc(hostedMessages.receivedAt), desc(hostedMessages.id)).limit(1)
          : [];
        const [inserted] = await tx.insert(hostedMessages).values({
          id, userId: user.id, domainId: owned.id, providerEmailId,
          threadId, direction: "outbound", folder: newerInbound?.folder ?? "sent", unread: false,
          from: { name: user.name, email: sender }, to: parseAddressList(input.to),
          cc: parseAddressList(input.cc), bcc: parseAddressList(input.bcc), subject: input.subject,
          text, html,
          headers: { ...headers, ...(input.sendId && { remailSendId: input.sendId }) },
          receivedAt: sentAt,
        }).onConflictDoNothing({ target: hostedMessages.providerEmailId }).returning({ id: hostedMessages.id });
        if (!inserted) {
          // An earlier attempt was already recorded; report that message.
          const [recorded] = await tx
            .select({
              id: hostedMessages.id,
              threadId: hostedMessages.threadId,
              receivedAt: hostedMessages.receivedAt,
            })
            .from(hostedMessages)
            .where(
              and(
                eq(hostedMessages.userId, user.id),
                eq(hostedMessages.providerEmailId, providerEmailId),
              ),
            );
          return recorded;
        }
        if (source && !newerInbound) {
          // A sent reply belongs only in Sent until another participant
          // replies. Clear stale Inbox/unread state from the whole thread.
          await tx
            .update(hostedMessages)
            .set({ folder: "sent", unread: false })
            .where(
              and(
                thread,
                or(eq(hostedMessages.direction, "outbound"), lte(hostedMessages.receivedAt, source.receivedAt)),
              ),
            );
        }
        if (attachments.length) {
          await tx.insert(hostedAttachments).values(
            attachments.map((file) => ({
              id: crypto.randomUUID(),
              messageId: id,
              filename: file.filename,
              mimeType: file.mimeType,
              size: file.size,
              contentId: file.contentId ?? null,
              inline: file.inline ?? false,
              content: file.data,
            })),
          );
        }
      });
      let existing: Awaited<ReturnType<typeof record>>;
      try {
        existing = await retryTransaction(record);
      } catch (error) {
        console.error("mail/send record", describeError(error));
        throw new UncertainSendError(
          "Your message was sent, but it could not be saved to Sent. Try again to save it. It will not be delivered twice.",
        );
      }
      if (existing) {
        return {
          id: existing.id,
          threadId: existing.threadId,
          sentAt: existing.receivedAt.toISOString(),
        };
      }
      return { id, threadId, sentAt: sentAt.toISOString() };
    },
    async saveDraft(rawInput) {
      const input = storableInput(rawInput);
      const domains = await listUserDomains(user);
      const sender = (input.from ?? mailAccount.email).trim().toLowerCase();
      const owned = domains.find((item) => sender.endsWith(`@${item.name}`));
      if (!owned) throw new MailError("Choose a sender on one of your domains.");

      const existing = input.id
        ? (
            await database
              .select({ id: hostedMessages.id })
              .from(hostedMessages)
              .where(
                and(
                  eq(hostedMessages.userId, user.id),
                  eq(hostedMessages.id, input.id),
                  eq(hostedMessages.folder, "drafts"),
                ),
              )
          )[0]
        : undefined;
      if (input.id && !existing) throw new MailError("Draft not found.");

      const id = existing?.id ?? crypto.randomUUID();
      const context = Object.fromEntries(
        Object.entries({
          inReplyTo: input.inReplyTo,
          threadId: input.threadId,
          forwardOf: input.forwardOf,
          sendId: input.sendId,
        }).filter(([, value]) => value),
      );
      const now = new Date();
      const values = {
        userId: user.id,
        domainId: owned.id,
        // A draft is its own thread, so conversation actions never reach it.
        threadId: id,
        direction: "outbound",
        folder: "drafts",
        unread: false,
        from: { name: user.name, email: sender },
        to: parseAddressList(input.to),
        cc: parseAddressList(input.cc),
        bcc: parseAddressList(input.bcc),
        subject: input.subject,
        text: input.text,
        html: input.html ?? null,
        headers: Object.keys(context).length ? { [DRAFT_CONTEXT]: context } : {},
        receivedAt: now,
      };

      await database.transaction(async (tx) => {
        if (existing) {
          const [updated] = await tx
            .update(hostedMessages)
            .set(values)
            .where(
              and(
                eq(hostedMessages.userId, user.id),
                eq(hostedMessages.id, id),
                eq(hostedMessages.folder, "drafts"),
              ),
            ).returning({ id: hostedMessages.id });
          if (!updated) throw new MailError("Draft not found.");
          await tx
            .delete(hostedAttachments)
            .where(eq(hostedAttachments.messageId, id));
        } else {
          await tx.insert(hostedMessages).values({
            id,
            providerEmailId: `draft:${id}`,
            ...values,
          });
        }
        if (input.attachments?.length) {
          await tx.insert(hostedAttachments).values(
            input.attachments.map((file) => ({
              id: crypto.randomUUID(),
              messageId: id,
              filename: file.filename,
              mimeType: file.mimeType,
              size: file.size,
              contentId: null,
              inline: false,
              content: file.data,
            })),
          );
        }
      });
      return { id, version: now.toISOString() };
    },
    async deleteDraft(id) {
      const deleted = await database
        .delete(hostedMessages)
        .where(
          and(
            eq(hostedMessages.userId, user.id),
            eq(hostedMessages.id, id),
            eq(hostedMessages.folder, "drafts"),
          ),
        )
        .returning({ id: hostedMessages.id });
      return deleted.length > 0;
    },
    async listDomains() { return listUserDomains(user); },
    async addDomain(name, mailboxLocalPart) {
      const normalized = name.trim().toLowerCase().replace(/\.$/, "");
      if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(normalized)) {
        throw new MailError("Enter a valid domain name.");
      }
      const mailbox = `${mailboxLocalPart}@${normalized}`;
      const existing = await getDomainByName(normalized);
      if (existing && existing.userId !== user.id) {
        throw new MailError("This domain is already connected to another Remail account.");
      }

      const resend = await getResend(user.id);
      let remote;
      if (existing) {
        remote = unwrapResend(await resend.domains.get(existing.id));
      } else {
        const listed = unwrapResend(await resend.domains.list({ limit: 100 }));
        const listedDomain = listed.data.find((domain) => domain.name === normalized);
        remote = listedDomain
          ? unwrapResend(await resend.domains.get(listedDomain.id))
          : unwrapResend(await resend.domains.create({
              name: normalized,
              capabilities: { sending: "enabled", receiving: "enabled" },
            }));
      }
      const setup = domainSetup(remote, mailbox);
      return saveUserDomain(user, setup);
    },
    async verifyDomain(id) {
      const current = await getUserDomain(user, id);
      if (!current) throw new MailError("Domain not found.");
      const resend = await getResend(user.id);
      await resend.domains.verify(id);
      const remote = unwrapResend(await resend.domains.get(id));
      return saveUserDomain(user, domainSetup(remote, current.mailbox));
    },
  };
}
