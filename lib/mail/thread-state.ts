import { parseSearchQuery } from "./search-query.ts";
import type { ThreadBulkAction } from "./thread-selection.ts";
import type { ThreadListQuery } from "./types";

type Activity = { date?: string; count?: number };
type Snapshot = { at: number; order: number; requested?: boolean };

type ThreadFields = {
  id: string;
  unread: boolean;
  folder?: string;
  favorite?: boolean;
  date?: string;
  messageCount?: number;
};

type ChangeField = "unread" | "folder" | "starred";

type RecentChange = {
  field: ChangeField;
  value: boolean | string;
  /** Null while the save is still running. */
  settled: { at: number; order: number; confirmed?: number } | null;
  /** Newest activity known when the user acted. Anything newer is a reply. */
  seen: Activity | null;
  /** State immediately before this action, including earlier pending actions. */
  thread?: ThreadFields;
};

// Only a router snapshot with an unknown request time needs this fallback.
const RECENT_CHANGE_MS = 60_000;
const CHANGED_THREAD_LIMIT = 1000;
const SEEN_THREAD_LIMIT = 2000;

// The single source of optimistic state. Lists, open conversations and badges
// all derive from it, so removing a failed change rolls every one of them back.
const changes = new Map<string, RecentChange[]>();
const lastSeen = new Map<string, Activity>();
const saves = new Map<string, Promise<unknown>>();
const listeners = new Set<() => void>();
let version = 0;

// Orders saves against refreshes. Clock time is too coarse: a refresh usually
// starts in the same millisecond as the save it follows.
let order = 0;
let refreshStart: Snapshot | null = null;
const received = new WeakMap<object, Snapshot>();

function changeKey(accountId: string, threadId: string) {
  return `${accountId}\u0000${threadId}`;
}

function notify() {
  version += 1;
  for (const listener of listeners) listener();
}

export function subscribeThreadChanges(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function threadChangesVersion() {
  return version;
}

/** Remember when an explicit fetch started, even if it finishes after a save. */
export function beginMailboxRequest() {
  const stamp = { at: Date.now(), order: ++order, requested: true };
  received.set(stamp, stamp);
  return stamp;
}

/** Data that arrives before `endMailboxRefresh` may be as old as this moment. */
export function beginMailboxRefresh() {
  refreshStart = beginMailboxRequest();
  return refreshStart;
}

export function endMailboxRefresh(start = refreshStart) {
  if (start === refreshStart) refreshStart = null;
}

/** When this server data was requested, or first seen if that is unknown. */
function receivedAt(data: object) {
  let stamp = received.get(data);
  if (!stamp) {
    order += 1;
    stamp = refreshStart ?? { at: Date.now(), order };
    received.set(data, stamp);
  }
  return stamp;
}

/** Marks rows copied out of `source` as being exactly as old as `source`. */
export function keepListAge<T extends object>(copy: T, source: object) {
  received.set(copy, receivedAt(source));
  return copy;
}

/** Back/forward navigation can re-deliver a previously rendered object. */
export function isOlderSnapshot(next: object, previous: object) {
  const before = receivedAt(previous);
  return receivedAt(next).order < before.order;
}

function isNewer(activity: Activity, seen: Activity) {
  return (
    (activity.date !== undefined &&
      seen.date !== undefined &&
      Date.parse(activity.date) > Date.parse(seen.date)) ||
    (activity.count !== undefined &&
      seen.count !== undefined &&
      activity.count > seen.count)
  );
}

function activityOf(thread: ThreadFields): Activity {
  return { date: thread.date, count: thread.messageCount };
}

// A search can match only some messages of a thread, so keep the maximum.
function noteActivity(key: string, activity: Activity) {
  const seen = lastSeen.get(key);
  const next: Activity = {
    date:
      seen?.date !== undefined &&
      (activity.date === undefined ||
        Date.parse(seen.date) > Date.parse(activity.date))
        ? seen.date
        : activity.date,
    count:
      seen?.count !== undefined &&
      (activity.count === undefined || seen.count > activity.count)
        ? seen.count
        : activity.count,
  };
  lastSeen.delete(key);
  lastSeen.set(key, next);
  if (lastSeen.size > SEEN_THREAD_LIMIT) {
    lastSeen.delete(lastSeen.keys().next().value as string);
  }
}

/** True when a reply has been seen since `thread` was read from a list. */
export function hasNewerActivity(
  accountId: string,
  thread: Pick<ThreadFields, "id" | "date" | "messageCount">,
) {
  const seen = lastSeen.get(changeKey(accountId, thread.id));
  return Boolean(seen && isNewer(seen, { date: thread.date, count: thread.messageCount }));
}

/** Searches may show only a subset of the messages already seen in a thread. */
export function activityAtAction(accountId: string, thread: ThreadFields) {
  const key = changeKey(accountId, thread.id);
  noteActivity(key, activityOf(thread));
  const seen = lastSeen.get(key)!;
  return { id: thread.id, date: seen.date, messageCount: seen.count };
}

function recordChange(key: string, change: Omit<RecentChange, "settled" | "seen">) {
  if (change.thread) noteActivity(key, activityOf(change.thread));
  const entry: RecentChange = {
    ...change,
    settled: null,
    seen: lastSeen.get(key) ?? null,
  };
  const entries = changes.get(key) ?? [];
  changes.delete(key);
  const retained = entries.filter((item, index) => !item.settled || index >= entries.length - 19);
  changes.set(key, [...retained, entry]);
  if (changes.size > CHANGED_THREAD_LIMIT) {
    for (const [oldKey, old] of changes) {
      if (old.every((item) => item.settled)) {
        changes.delete(oldKey);
        break;
      }
    }
  }
  notify();
  return entry;
}

function dropChange(key: string, entry: RecentChange) {
  const history = changes.get(key) ?? [];
  if (entry.thread) rebaseLaterChanges(history, entry, entry.thread);
  const entries = history.filter((item) => item !== entry);
  if (entries.length > 0) changes.set(key, entries);
  else changes.delete(key);
  notify();
}

function rebaseLaterChanges(
  history: RecentChange[],
  entry: RecentChange,
  baseline: ThreadFields,
) {
  // Later actions may have seen this optimistic value. Correct their starting
  // point too, e.g. an archive after a failed read still moves an unread badge.
  const index = history.indexOf(entry);
  if (index >= 0) {
    const field = entry.field === "starred" ? "favorite" : entry.field;
    for (const later of history.slice(index + 1)) {
      if (entry.seen && later.seen && isNewer(later.seen, entry.seen)) break;
      if (later.thread) {
        later.thread = { ...later.thread, [field]: baseline[field] };
      }
      if (later.field === entry.field) break;
    }
  }
}

type PatchBody = Record<string, unknown>;

/** Saves for one thread run in order, so the server ends on the last one. */
async function save(
  accountId: string,
  threadId: string,
  change: Omit<RecentChange, "settled" | "seen"> | null,
  body: PatchBody | ((entry: RecentChange | null) => PatchBody | null | Promise<PatchBody | null>),
  request: typeof fetch,
  failure: string,
) {
  const key = changeKey(accountId, threadId);
  const entry = change ? recordChange(key, change) : null;
  const send = async () => {
    try {
      const prepared = typeof body === "function" ? body(entry) : body;
      const payload = prepared instanceof Promise ? await prepared : prepared;
      if (!payload) {
        if (entry) dropChange(key, entry);
        return false;
      }
      const response = await request(
        `/api/mail/threads/${encodeURIComponent(threadId)}?account=${encodeURIComponent(accountId)}`,
        {
          method: "PATCH",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      if (!response.ok) throw new Error(failure);
      if (entry) {
        entry.settled = { at: Date.now(), order: ++order };
        notify();
      }
      return true;
    } catch (error) {
      if (entry) dropChange(key, entry);
      throw error;
    }
  };
  const previous = saves.get(key);
  const current = previous ? previous.then(send, send) : send();
  saves.set(key, current);
  try {
    return await current;
  } finally {
    if (saves.get(key) === current) saves.delete(key);
  }
}

/** Views that list threads from several folders, but never these. */
const NEVER_SPANNED = ["drafts", "spam", "trash"];

function spansFolders(view: string, query?: ThreadListQuery) {
  return (
    view === "sent" || view === "starred" || parseSearchQuery(query?.q).anywhere
  );
}

/** The folder a thread is in, which can differ from the view that lists it. */
export function threadFolder(view: string, thread: { folder?: string }) {
  const viewed = view === "smart" ? "inbox" : view;
  // An open conversation reports the folder of its newest message, which can
  // be an unsent draft. Drafts do not move with the conversation.
  if (thread.folder === "drafts" && viewed !== "drafts") return viewed;
  return thread.folder ?? viewed;
}

function currentChange(
  entries: readonly RecentChange[] | undefined,
  field: ChangeField,
  thread: ThreadFields,
  listAge: Snapshot,
) {
  const entry = entries?.findLast((item) => item.field === field);
  if (!entry || (entry.seen && isNewer(activityOf(thread), entry.seen))) return;
  const { settled } = entry;
  if (!settled || listAge.order < settled.order) return entry;
  if (listAge.requested || (settled.confirmed !== undefined && listAge.order >= settled.confirmed)) return;
  if (settled.at >= listAge.at - RECENT_CHANGE_MS) return entry;
}

function withChanges<T extends ThreadFields>(
  thread: T,
  entries: readonly RecentChange[] | undefined,
  listAge: Snapshot,
): T {
  // A completed save can only override older data. Once a request that started
  // after it has returned, even a subsequent navigation must respect that result.
  confirmChanges(entries, listAge);
  const unread = currentChange(entries, "unread", thread, listAge);
  const folder = currentChange(entries, "folder", thread, listAge);
  const starred = currentChange(entries, "starred", thread, listAge);
  if (!unread && !folder && !starred) return thread;
  return {
    ...thread,
    ...(unread && { unread: unread.value }),
    ...(folder && { folder: folder.value }),
    ...(starred && { favorite: starred.value }),
  };
}

function confirmChanges(entries: readonly RecentChange[] | undefined, age: Snapshot) {
  if (!age.requested) return;
  for (const { settled } of entries ?? []) {
    if (settled && settled.order < age.order) settled.confirmed ??= age.order;
  }
}

export type RecentThreadOptions = {
  query?: ThreadListQuery;
  /** Set on the first rows of a list so an undone move can reappear in it. */
  restore?: boolean;
  hasMore?: boolean;
  /** Keeps threads that were read since the list loaded in unread-only lists. */
  keepRead?: boolean;
};

/**
 * Applies recent changes to a server list that may be older than they are. A
 * thread with activity newer than the change is a reply and is left alone.
 */
export function applyRecentThreadChanges<T extends ThreadFields>(
  accountId: string,
  view: string,
  threads: readonly T[],
  options: RecentThreadOptions = {},
): T[] {
  const { query } = options;
  const viewed = view === "smart" ? "inbox" : view;
  const spanning = spansFolders(view, query);
  const unreadOnly =
    !options.keepRead &&
    (view === "smart" || Boolean(query?.unread) || parseSearchQuery(query?.q).unread);
  const listAge = receivedAt(threads);
  const belongs = (thread: ThreadFields, original?: ThreadFields) =>
    (thread.folder === original?.folder ||
      (spanning
        ? !NEVER_SPANNED.includes(thread.folder ?? "")
        : thread.folder === viewed)) &&
    !(unreadOnly && !thread.unread && original?.unread !== false) &&
    !(view === "starred" && thread.favorite === false);

  const result: T[] = [];
  const listed = new Set<string>();
  for (const thread of threads) {
    const key = changeKey(accountId, thread.id);
    listed.add(thread.id);
    noteActivity(key, activityOf(thread));
    const entries = changes.get(key);
    for (const entry of entries ?? []) entry.seen ??= activityOf(thread);
    const current = withChanges(thread, entries, listAge);
    if (current === thread || belongs(current, thread)) {
      result.push(keepListAge(current, threads));
    }
  }

  const byDate = (query?.sort ?? "date") === "date";
  if (options.restore && byDate && !query?.q && !query?.hasAttachment && !spanning) {
    for (const [key, entries] of changes) {
      const move = entries.findLast((entry) => entry.field === "folder");
      if (
        !move?.thread ||
        move.value !== viewed ||
        listed.has(move.thread.id) ||
        key !== changeKey(accountId, move.thread.id) ||
        (move.settled && move.settled.order < listAge.order) ||
        hasNewerActivity(accountId, move.thread)
      ) {
        continue;
      }
      const thread = withChanges(move.thread, entries, listAge) as T;
      if (!belongs(thread)) continue;
      const direction = query?.order === "asc" ? -1 : 1;
      const index = result.findIndex(
        (item) =>
          (Date.parse(thread.date ?? "") - Date.parse(item.date ?? "")) * direction > 0,
      );
      if (index === -1 && options.hasMore) continue;
      result.splice(index === -1 ? result.length : index, 0, thread);
    }
  }
  return keepListAge(result, threads);
}

/** Applies recent changes to one open conversation without ever hiding it. */
export function applyRecentChangesToThread<T extends ThreadFields>(
  accountId: string,
  thread: T,
): T {
  const key = changeKey(accountId, thread.id);
  noteActivity(key, activityOf(thread));
  return keepListAge(withChanges(thread, changes.get(key), receivedAt(thread)), thread);
}

/**
 * Whether a save was running at any point while this data was being fetched.
 * Its numbers may or may not include that save, so they cannot be corrected.
 */
export function overlapsSave(accountId: string, data: object) {
  const age = receivedAt(data);
  for (const [key, entries] of changes) {
    if (!key.startsWith(`${accountId}\u0000`)) continue;
    if (entries.some((entry) => !entry.settled || entry.settled.order > age.order)) {
      return true;
    }
  }
  return false;
}

/** A refresh can confirm a save even when the affected row left the view. */
export function confirmMailboxRefresh(accountId: string, data: object) {
  const age = receivedAt(data);
  for (const [key, entries] of changes) {
    if (key.startsWith(`${accountId}\u0000`)) confirmChanges(entries, age);
  }
}

/** Badge changes that `data` does not include yet, by view id. */
export function pendingUnreadCounts(accountId: string, data: object) {
  const age = receivedAt(data);
  const totals: Record<string, number> = {};
  for (const [key, entries] of changes) {
    if (!key.startsWith(`${accountId}\u0000`)) continue;
    for (const entry of entries) {
      if (entry.settled && entry.settled.order <= age.order) continue;
      for (const [view, delta] of Object.entries(badgeChanges(entry))) {
        totals[view] = (totals[view] ?? 0) + delta;
      }
    }
  }
  return totals;
}

function unreadCountChange(folder: string, delta: number): Record<string, number> {
  return folder === "inbox"
    ? { inbox: delta, smart: delta }
    : { [folder]: delta };
}

function badgeChanges({ thread, field, value }: RecentChange): Record<string, number> {
  if (!thread?.folder) return {};
  if (field === "unread") {
    const delta = Number(value) - Number(thread.unread);
    if (!delta) return {};
    return {
      ...unreadCountChange(thread.folder, delta),
      ...(thread.favorite && { starred: delta }),
    };
  }
  if (!thread.unread) return {};
  if (field === "starred") {
    const delta = Number(value) - Number(Boolean(thread.favorite));
    return delta ? { starred: delta } : {};
  }
  if (value === thread.folder) return {};
  return {
    ...unreadCountChange(thread.folder, -1),
    ...unreadCountChange(String(value), 1),
  };
}

/** The folder an action moves a thread to, or null when it moves nothing. */
export function actionDestination(action: ThreadBulkAction) {
  if (action.type === "archive") return "archived";
  if (action.type === "move") return action.destination;
  if (action.type === "collection" && action.removeFromList) {
    return action.selected ? `collection:${action.collectionId}` : "inbox";
  }
  return null;
}

/** The action that moves a thread to `folder`, if the server offers one. */
export function moveAction(folder: string): ThreadBulkAction | null {
  if (folder === "archived") return { type: "archive" };
  if (folder === "inbox" || folder === "spam" || folder === "trash") {
    return { type: "move", destination: folder };
  }
  if (folder.startsWith("collection:")) {
    return {
      type: "collection",
      collectionId: folder.slice("collection:".length),
      selected: true,
      removeFromList: true,
    };
  }
  return null;
}

type MoveSaveOptions = {
  canSend?: () => boolean;
  onSend?: (source: string) => void;
  /** Resolves the inverse after the original move settles. Null cancels it. */
  resolveUndo?: () => Promise<ThreadBulkAction | null>;
};

/** Shows an action at once and saves it. Rejects and rolls back on failure. */
export function saveThreadAction(
  accountId: string,
  view: string,
  thread: ThreadFields,
  action: ThreadBulkAction,
  request: typeof fetch = fetch,
  options?: MoveSaveOptions,
): Promise<boolean> {
  const from = threadFolder(view, thread);
  const before = withChanges(
    { ...thread, folder: from },
    changes.get(changeKey(accountId, thread.id)),
    receivedAt(thread),
  );
  if (action.type === "unread") {
    return save(
      accountId,
      thread.id,
      {
        field: "unread",
        value: action.unread,
        thread: before,
      },
      {
        unread: action.unread,
        readThrough: action.unread ? undefined : thread.date,
      },
      request,
      "Unable to update this thread.",
    );
  }
  if (action.type === "starred") {
    return save(
      accountId,
      thread.id,
      {
        field: "starred",
        value: action.starred,
        thread: before,
      },
      { action: "star", starred: action.starred },
      request,
      "Unable to update this star.",
    );
  }
  const destination = actionDestination(action);
  const change = destination
    ? {
        field: "folder" as const,
        value: destination,
        thread: before,
      }
    : null;
  const body = (move: typeof action, fromFolder: string) =>
    move.type === "archive"
      ? { action: "archive", fromFolder }
      : move.type === "move"
        ? { action: "move", destination: move.destination, fromFolder }
        : {
            action: "collection",
            collectionId: move.collectionId,
            selected: move.selected,
            fromFolder,
          };
  return save(
    accountId,
    thread.id,
    change,
    (entry) => {
      const prepare = (next: ThreadBulkAction | null) => {
        if (!next || next.type === "unread" || next.type === "starred" || options?.canSend?.() === false) return null;
        const fromFolder = entry?.thread?.folder ?? before.folder;
        const destination = actionDestination(next);
        if (entry && destination && destination !== entry.value) {
          entry.value = destination;
          rebaseLaterChanges(changes.get(changeKey(accountId, thread.id)) ?? [], entry, {
            ...before,
            folder: destination,
          });
          notify();
        }
        options?.onSend?.(fromFolder);
        return body(next, fromFolder);
      };
      return options?.resolveUndo ? options.resolveUndo().then(prepare) : prepare(action);
    },
    request,
    "Unable to move this thread.",
  );
}

export function persistThreadUnread(
  accountId: string,
  threadId: string,
  unread: boolean,
  request: typeof fetch = fetch,
) {
  return save(
    accountId,
    threadId,
    { field: "unread", value: unread },
    { unread },
    request,
    "Unable to update this thread.",
  );
}

export function persistThreadArchive(
  accountId: string,
  threadId: string,
  fromFolder: string,
  request: typeof fetch = fetch,
) {
  return save(
    accountId,
    threadId,
    { field: "folder", value: "archived" },
    { action: "archive", fromFolder },
    request,
    "Unable to archive this thread.",
  );
}

export function persistThreadStarred(
  accountId: string,
  threadId: string,
  starred: boolean,
  request: typeof fetch = fetch,
) {
  return save(
    accountId,
    threadId,
    { field: "starred", value: starred },
    { action: "star", starred },
    request,
    "Unable to update this star.",
  );
}

export function persistThreadMove(
  accountId: string,
  threadId: string,
  destination: "inbox" | "spam" | "trash",
  fromFolder: string,
  request: typeof fetch = fetch,
) {
  return save(
    accountId,
    threadId,
    { field: "folder", value: destination },
    { action: "move", destination, fromFolder },
    request,
    "Unable to move this thread.",
  );
}

export function persistThreadCollection(
  accountId: string,
  threadId: string,
  collectionId: string,
  selected: boolean,
  fromFolder: string,
  request: typeof fetch = fetch,
) {
  return save(
    accountId,
    threadId,
    {
      field: "folder",
      value: selected ? `collection:${collectionId}` : "inbox",
    },
    { action: "collection", collectionId, selected, fromFolder },
    request,
    "Unable to update this conversation.",
  );
}
