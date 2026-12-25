import { parseSearchQuery } from "./search-query.ts";
import type { Thread, ThreadDetail, ThreadListPage, ThreadListQuery } from "./types";

export const PAGE_SIZE = 20;
const PAGE_CAP = 50;

export function toListItem(thread: ThreadDetail): Thread {
  const { messages, ...rest } = thread;
  return {
    ...rest,
    hasAttachment:
      rest.hasAttachment ??
      messages.some((message) => message.attachments.some((file) => !file.inline)),
  };
}

export function pageThreads(
  threads: Thread[],
  query: ThreadListQuery = {},
): ThreadListPage {
  const unread = threads.filter((thread) => thread.unread).length;
  const filtered = filterThreads(threads, query);
  const sorted = sortThreads(filtered, query);
  const limit = clamp(query.limit ?? PAGE_SIZE, 1, PAGE_CAP);
  const offset = Math.max(0, query.offset ?? 0);
  return {
    threads: sorted.slice(offset, offset + limit),
    total: sorted.length,
    unread,
    hasMore: offset + limit < sorted.length,
  };
}

function filterThreads(threads: Thread[], query: ThreadListQuery) {
  const search = parseSearchQuery(query.q);
  return threads.filter((thread) => {
    if ((query.unread || search.unread) && !thread.unread) return false;
    if ((query.hasAttachment || search.hasAttachment) && !thread.hasAttachment) {
      return false;
    }
    // ISO timestamps sort as text, and `in:anywhere` depends on the given threads.
    if (search.after && thread.date < search.after) return false;
    if (search.before && thread.date >= search.before) return false;
    const sender = `${thread.from.name} ${thread.from.email}`.toLowerCase();
    const subject = thread.subject.toLowerCase();
    const all = `${subject} ${thread.snippet.toLowerCase()} ${sender}`;
    // List items carry no recipients, so demo mode matches `to:` against all text.
    return (
      search.from.every((term) => sender.includes(term)) &&
      search.subject.every((term) => subject.includes(term)) &&
      [...search.to, ...search.terms].every((term) => all.includes(term))
    );
  });
}

function sortThreads(threads: Thread[], query: ThreadListQuery) {
  const dir = query.order === "asc" ? 1 : -1;
  const key = query.sort ?? "date";
  return [...threads].sort((a, b) => {
    const left = sortValue(a, key);
    const right = sortValue(b, key);
    if (left < right) return -1 * dir;
    if (left > right) return 1 * dir;
    return b.date.localeCompare(a.date);
  });
}

function sortValue(thread: Thread, key: NonNullable<ThreadListQuery["sort"]>) {
  if (key === "from") return (thread.from.name || thread.from.email).toLowerCase();
  if (key === "subject") return thread.subject.toLowerCase();
  return thread.date;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}
