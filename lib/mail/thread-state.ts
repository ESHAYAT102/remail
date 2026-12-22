type RecentChange = {
  at: number;
  unread?: boolean;
  destination?: string;
  // Latest activity seen for the thread when the first list arrived after the
  // change. Newer activity means a reply, which must not be hidden.
  seenDate?: string;
  seenCount?: number;
};

// A page refresh or the router cache can deliver a list rendered before a save
// finished. Remember recent changes briefly so that older data cannot undo them.
const RECENT_CHANGE_MS = 60_000;
const recentChanges = new Map<string, RecentChange>();
// Latest activity last rendered for each thread, captured before any change.
const lastSeen = new Map<string, { date?: string; count?: number }>();
const LAST_SEEN_LIMIT = 2000;

function changeKey(accountId: string, threadId: string) {
  return `${accountId}\u0000${threadId}`;
}

function recordChange(
  accountId: string,
  threadId: string,
  patch: Omit<RecentChange, "at">,
) {
  const key = changeKey(accountId, threadId);
  const seen = lastSeen.get(key);
  const previous = recentChanges.get(key);
  recentChanges.set(key, {
    seenDate: seen?.date,
    seenCount: seen?.count,
    ...previous,
    ...patch,
    at: Date.now(),
  });
  return () => {
    const current = recentChanges.get(key);
    if (!current) return;
    for (const field of Object.keys(patch) as Array<keyof typeof patch>) {
      delete current[field];
    }
    if (current.unread === undefined && current.destination === undefined) {
      recentChanges.delete(key);
    }
  };
}

function touchChange(accountId: string, threadId: string) {
  const current = recentChanges.get(changeKey(accountId, threadId));
  if (current) current.at = Date.now();
}

export function applyRecentThreadChanges<
  T extends {
    id: string;
    unread: boolean;
    date?: string;
    messageCount?: number;
  },
>(accountId: string, folder: string, threads: readonly T[]): T[] {
  const view = folder === "smart" ? "inbox" : folder;
  const now = Date.now();
  const result: T[] = [];
  for (const thread of threads) {
    const key = changeKey(accountId, thread.id);
    const change = recentChanges.get(key);
    if (!change) {
      lastSeen.delete(key);
      lastSeen.set(key, { date: thread.date, count: thread.messageCount });
      if (lastSeen.size > LAST_SEEN_LIMIT) {
        lastSeen.delete(lastSeen.keys().next().value as string);
      }
    }
    if (change && now - change.at > RECENT_CHANGE_MS) {
      recentChanges.delete(key);
    } else if (change) {
      if (change.seenDate === undefined && change.seenCount === undefined) {
        change.seenDate = thread.date;
        change.seenCount = thread.messageCount;
      } else if (
        (thread.date !== undefined &&
          change.seenDate !== undefined &&
          Date.parse(thread.date) > Date.parse(change.seenDate)) ||
        (thread.messageCount !== undefined &&
          change.seenCount !== undefined &&
          thread.messageCount > change.seenCount)
      ) {
        // A reply arrived after the change: show the thread as the server does.
        recentChanges.delete(key);
        result.push(thread);
        continue;
      }
      if (change.destination !== undefined && change.destination !== view) {
        continue;
      }
      if (change.unread !== undefined && change.unread !== thread.unread) {
        result.push({ ...thread, unread: change.unread });
        continue;
      }
    }
    result.push(thread);
  }
  return result;
}

export async function persistThreadUnread(
  accountId: string,
  threadId: string,
  unread: boolean,
  request: typeof fetch = fetch,
) {
  const undo = recordChange(accountId, threadId, { unread });
  let response: Response;
  try {
    response = await request(`/api/mail/threads/${encodeURIComponent(threadId)}?account=${encodeURIComponent(accountId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ unread }),
  });
  } catch (error) {
    undo();
    throw error;
  }
  if (!response.ok) {
    undo();
    throw new Error("Unable to update this thread.");
  }
  touchChange(accountId, threadId);
}

export async function persistThreadArchive(
  accountId: string,
  threadId: string,
  fromFolder: string,
  request: typeof fetch = fetch,
) {
  const undo = recordChange(accountId, threadId, { destination: "archived" });
  let response: Response;
  try {
    response = await request(`/api/mail/threads/${encodeURIComponent(threadId)}?account=${encodeURIComponent(accountId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "archive", fromFolder }),
  });
  } catch (error) {
    undo();
    throw error;
  }
  if (!response.ok) {
    undo();
    throw new Error("Unable to archive this thread.");
  }
  touchChange(accountId, threadId);
}

export async function persistThreadStarred(
  accountId: string,
  threadId: string,
  starred: boolean,
  request: typeof fetch = fetch,
) {
  const response = await request(
    `/api/mail/threads/${encodeURIComponent(threadId)}?account=${encodeURIComponent(accountId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "star", starred }),
    },
  );
  if (!response.ok) throw new Error("Unable to update this star.");
}

export async function persistThreadMove(
  accountId: string,
  threadId: string,
  destination: "inbox" | "spam" | "trash",
  fromFolder: string,
  request: typeof fetch = fetch,
) {
  const undo = recordChange(accountId, threadId, { destination });
  let response: Response;
  try {
    response = await request(
    `/api/mail/threads/${encodeURIComponent(threadId)}?account=${encodeURIComponent(accountId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "move", destination, fromFolder }),
    },
  );
  } catch (error) {
    undo();
    throw error;
  }
  if (!response.ok) {
    undo();
    throw new Error("Unable to move this thread.");
  }
  touchChange(accountId, threadId);
}

export async function persistThreadCollection(
  accountId: string,
  threadId: string,
  collectionId: string,
  selected: boolean,
  fromFolder: string,
  request: typeof fetch = fetch,
) {
  const response = await request(
    `/api/mail/threads/${encodeURIComponent(threadId)}?account=${encodeURIComponent(accountId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "collection",
        collectionId,
        selected,
        fromFolder,
      }),
    },
  );
  if (!response.ok) throw new Error("Unable to update this conversation.");
}
