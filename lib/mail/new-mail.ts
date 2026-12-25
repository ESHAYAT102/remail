import type { Thread, ThreadListPage } from "./types";

/**
 * Mail can be stored a while after it was received, for example when a webhook
 * is retried. Accept dates this far behind the previous check so that late mail
 * still counts as new. Older mail that turns up was moved or marked unread.
 */
export const LATE_ARRIVAL_MS = 10 * 60_000;

/** More conversations than this are announced together. */
export const MAX_SEPARATE_NOTIFICATIONS = 3;

export type NewMailState = {
  /** Mail received at or before this server time is never new. */
  floor: number;
  /** Latest known activity for each Inbox thread that is newer than `floor`. */
  seen: Record<string, number>;
};

type InboxThread = Pick<Thread, "id" | "date" | "unread" | "from" | "subject">;

export type InboxSnapshot = {
  threads: readonly InboxThread[];
  hasMore: ThreadListPage["hasMore"];
};

/**
 * Compares the newest Inbox page, read threads included, with the last one.
 * Without an earlier state the page is a baseline, so nothing in it is new.
 */
export function detectNewMail<T extends InboxThread>(
  previous: NewMailState | null,
  page: { threads: readonly T[]; hasMore: boolean },
  {
    now,
    seenThrough = 0,
  }: {
    /** Current server time. */
    now: number;
    /** Server time up to which the reader already had Remail in front of them. */
    seenThrough?: number;
  },
): { state: NewMailState; arrived: T[] } {
  const dated = page.threads
    .map((thread) => ({ thread, at: Date.parse(thread.date) }))
    .filter(({ at }) => Number.isFinite(at));

  const arrived = previous
    ? dated
        .filter(
          ({ thread, at }) =>
            thread.unread &&
            at > previous.floor &&
            at > seenThrough &&
            at > (seenAt(previous, thread.id) ?? 0),
        )
        .sort((a, b) => a.at - b.at)
        .map(({ thread }) => thread)
    : [];

  // Threads past the end of the page are unknown, so nothing that old may be
  // reported later when it moves onto the page.
  const pageEnd = page.hasMore ? Math.min(...dated.map(({ at }) => at)) : 0;
  const floor = Math.max(
    previous?.floor ?? 0,
    now - LATE_ARRIVAL_MS,
    Number.isFinite(pageEnd) ? pageEnd : 0,
  );

  const latest = new Map(Object.entries(previous?.seen ?? {}));
  for (const { thread, at } of dated) {
    latest.set(thread.id, Math.max(latest.get(thread.id) ?? 0, at));
  }
  return {
    state: {
      floor,
      seen: Object.fromEntries([...latest].filter(([, at]) => at > floor)),
    },
    arrived,
  };
}

function seenAt(state: NewMailState, threadId: string) {
  return Object.hasOwn(state.seen, threadId) ? state.seen[threadId] : undefined;
}

export type StoredNewMail = NewMailState & {
  /** Identifies one period with notifications turned on. */
  session: string;
  /** Device time of the last completed check. */
  polledAt: number;
  unread: number;
};

export function parseStoredNewMail(
  raw: string | null,
  session: string,
): StoredNewMail | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<StoredNewMail> | null;
    if (
      !value ||
      value.session !== session ||
      !Number.isFinite(value.floor) ||
      !Number.isFinite(value.polledAt) ||
      !Number.isFinite(value.unread) ||
      !value.seen ||
      typeof value.seen !== "object" ||
      !Object.values(value.seen).every(Number.isFinite)
    ) {
      return null;
    }
    return value as StoredNewMail;
  } catch {
    return null;
  }
}

export type NewMailNotice = {
  title: string;
  body: string;
  tag: string;
  /** The conversation to open, or null for the Inbox. */
  threadId: string | null;
};

export function newMailNotices(arrived: readonly InboxThread[]): NewMailNotice[] {
  if (arrived.length > MAX_SEPARATE_NOTIFICATIONS) {
    const last = arrived[arrived.length - 1];
    return [
      {
        title: `${arrived.length} conversations with new mail`,
        body: "Open Inbox to read them.",
        tag: `remail:inbox:${last.id}:${last.date}`,
        threadId: null,
      },
    ];
  }
  return arrived.map((thread) => ({
    title: thread.from.name || thread.from.email,
    body: thread.subject || "(no subject)",
    tag: `remail:thread:${thread.id}:${thread.date}`,
    threadId: thread.id,
  }));
}
