import { isOwnAddress } from "@/lib/mail/identity";
import { pageThreads, toListItem } from "@/lib/mail/list-query";
import { collectionIdFromView } from "@/lib/mail/routes";
import { parseSearchQuery, type ParsedSearch } from "@/lib/mail/search-query";
import type { Address, MailViewId, Message, ThreadDetail, ThreadListQuery } from "@/lib/mail/types";
import { htmlToPlainText } from "@/lib/resend/reply-content";
import type { SessionUser } from "@/lib/session";
import { OWNER_EMAIL, demoThreads } from "./catalog";
import { threadsFromFixtures } from "./from-fixtures";
import { listDemoSent, listDemoThreadChanges, listDemoThreadFolders } from "./store";

// Share only the original catalog, including a single in-flight fixtures read.
let catalog: Promise<ThreadDetail[]> | undefined;

export function demoCatalog() {
  return (catalog ??= threadsFromFixtures().then((fixtures) => {
    const subjects = new Set(demoThreads.map((thread) => thread.subject));
    return [...demoThreads, ...fixtures.filter((thread) => !subjects.has(thread.subject))];
  }).catch(() => demoThreads));
}

export function demoMailbox(user: SessionUser, seeds: ThreadDetail[]) {
  const saved = listDemoSent(user.id);
  const changes = listDemoThreadChanges(user.id);
  const folders = listDemoThreadFolders(user.id);
  const threads = new Map(seeds.map((thread) => [thread.id, thread]));
  // An edited catalog draft replaces its seed for this user only.
  for (const thread of saved) threads.set(thread.id, thread);

  const swap = (address: Address) => isOwnAddress(address.email, [OWNER_EMAIL])
    ? { name: user.name, email: user.email }
    : address;

  const savedIds = new Set(saved.map((thread) => thread.id));
  const result: ThreadDetail[] = [];
  for (const thread of threads.values()) {
    const state = changes[thread.id];
    const draft = thread.folder === "drafts";
    if (draft && state?.deletedDraft) continue;
    const folder = draft ? "drafts" : folders[thread.id] ?? thread.folder;
    const collectionId = collectionIdFromView(folder);
    const messages = savedIds.has(thread.id)
      ? thread.messages.map((message) => ({ ...message, sentByUser: true }))
      : thread.messages.map((message) => ({
          ...message,
          sentByUser: isOwnAddress(message.from.email, [OWNER_EMAIL]),
          from: swap(message.from),
          to: message.to.map(swap),
          cc: message.cc?.map(swap),
        }));
    const replies = state?.replies ?? [];
    const last = replies.at(-1);
    result.push({
      ...thread,
      draftId: draft ? thread.id : undefined,
      folder,
      collectionIds: collectionId ? [collectionId] : undefined,
      unread: state?.unread ?? thread.unread,
      favorite: state?.favorite ?? thread.favorite,
      from: last?.from ?? messages.at(-1)!.from,
      snippet: last?.snippet ?? thread.snippet,
      date: last?.date ?? thread.date,
      hasAttachment: last ? undefined : thread.hasAttachment,
      messageCount: messages.length + replies.length,
      messages: [...messages, ...replies],
    });
  }
  return result;
}

function matches(message: Message, search: ParsedSearch) {
  if (search.after && message.date < search.after) return false;
  if (search.before && message.date >= search.before) return false;
  const sender = `${message.from.name} ${message.from.email}`.toLowerCase();
  const recipients = [...message.to, ...(message.cc ?? [])]
    .map(({ name, email }) => `${name} ${email}`).join(" ").toLowerCase();
  const subject = message.subject.toLowerCase();
  if (!search.from.every((term) => sender.includes(term)) ||
      !search.to.every((term) => recipients.includes(term)) ||
      !search.subject.every((term) => subject.includes(term))) return false;
  if (!search.terms.length) return true;
  const body = message.text || htmlToPlainText(message.html ?? "");
  const all = `${subject} ${sender} ${recipients} ${body.toLowerCase()}`;
  return search.terms.every((term) => all.includes(term));
}

export function listDemoThreads(threads: ThreadDetail[], folder: MailViewId, query: ThreadListQuery = {}) {
  const search = parseSearchQuery(query.q);
  const sent = folder === "sent" && !search.anywhere;
  const items = threads.flatMap((thread) => {
    if (search.anywhere || sent || folder === "starred") {
      if (["drafts", "spam", "trash"].includes(thread.folder)) return [];
      if (!search.anywhere && folder === "starred" && !thread.favorite) return [];
    } else if (thread.folder !== (folder === "smart" ? "inbox" : folder)) return [];
    if ((folder === "smart" || query.unread || search.unread) && !thread.unread) return [];

    // Match before reducing to list items, which discard recipients and bodies.
    const messages = sent ? thread.messages.filter((message) => message.sentByUser) : thread.messages;
    const latest = messages.findLast((message) => !query.q || matches(message, search));
    if (!latest) return [];
    const item = toListItem({ ...thread, messages, hasAttachment: undefined });
    if ((query.hasAttachment || search.hasAttachment) && !item.hasAttachment) return [];
    return [{ ...item, from: { ...latest.from }, date: latest.date, snippet: latest.snippet }];
  });
  return pageThreads(items, { ...query, q: undefined });
}
