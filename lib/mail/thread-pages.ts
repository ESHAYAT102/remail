import { keepListAge } from "./thread-state.ts";
import type { Thread, ThreadListPage, ThreadListQuery } from "./types";

/** Changes whenever a refreshed first page means later rows may have moved. */
export function threadPageSignature(page: ThreadListPage) {
  return JSON.stringify([
    page.total,
    page.unread,
    page.threads.map((thread) => [
      thread.id,
      thread.date,
      thread.messageCount,
      thread.unread,
    ]),
  ]);
}

/**
 * Rows a refresh pushed off the end of page one, for example by new mail. They
 * are kept until the later rows are fetched again. A row missing from the
 * middle of the page was moved elsewhere and is not kept.
 */
export function rowsPushedOffPage(
  previous: ThreadListPage,
  next: ThreadListPage,
  query: ThreadListQuery,
): Thread[] {
  const last = next.threads.at(-1);
  if (!next.hasMore || !last || (query.sort ?? "date") !== "date") return [];
  const ids = new Set(next.threads.map((thread) => thread.id));
  const direction = query.order === "asc" ? -1 : 1;
  return keepListAge(
    previous.threads.filter(
      (thread) =>
        !ids.has(thread.id) &&
        (Date.parse(last.date) - Date.parse(thread.date)) * direction > 0,
    ),
    previous.threads,
  );
}

/** Joins pages in order. The first page wins when rows overlap. */
export function mergeThreadPages<T extends { id: string }>(
  pages: ReadonlyArray<readonly T[]>,
): T[] {
  const ids = new Set<string>();
  return pages.flat().filter((thread) => {
    if (ids.has(thread.id)) return false;
    ids.add(thread.id);
    return true;
  });
}

/**
 * The conversations around `threadId` in list order. Those that `listed` turns
 * down have left the list since `threads` was loaded and are skipped.
 */
export function threadNeighbours<T extends { id: string }>(
  threads: readonly T[],
  threadId: string,
  listed: (thread: T) => boolean = () => true,
): { previous: T | null; next: T | null } {
  const index = threads.findIndex((thread) => thread.id === threadId);
  if (index === -1) return { previous: null, next: null };
  return {
    previous: threads.slice(0, index).findLast(listed) ?? null,
    next: threads.slice(index + 1).find(listed) ?? null,
  };
}

/** What to open after a thread leaves the list: the next one, else the previous. */
export function threadAfterMove<T extends { id: string }>(
  threads: readonly T[],
  threadId: string,
  listed?: (thread: T) => boolean,
): T | null {
  const { previous, next } = threadNeighbours(threads, threadId, listed);
  return next ?? previous;
}
