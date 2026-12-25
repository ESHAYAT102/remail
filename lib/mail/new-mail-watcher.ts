import {
  detectNewMail,
  newMailNotices,
  parseStoredNewMail,
  type NewMailNotice,
  type StoredNewMail,
} from "./new-mail.ts";
import type { ThreadListPage } from "./types";

const POLL_MS = 60_000;
const MAX_BACKOFF_MS = 5 * 60_000;
const FOCUS_HEARTBEAT_MS = 5_000;
const FOCUS_RECHECK_MS = 10_000;
// The visible mailbox refreshes every three seconds, so mail that arrived just
// before focus was lost may not have been on screen yet.
const FOCUS_GRACE_MS = 5_000;
const PAGE_LIMIT = 50;

type WatcherOptions = {
  userId: string;
  accountId: string;
  session: string;
  onUnread: (unread: number) => void;
  onOpen: (threadId: string | null) => void;
};

// Watchers this page has already run. They continue after a layout change
// instead of treating the current Inbox as a first load again.
const started = new Set<string>();
// Resolves when the previous watcher in this page has released its lock, so an
// unavailable lock always belongs to another tab.
let released: Promise<unknown> = Promise.resolve();

/**
 * Watches the Inbox while this tab is open. Every tab may call this: a Web Lock
 * lets one of them check for mail, and another takes over when it closes.
 */
export function startNewMailWatcher({
  userId,
  accountId,
  session,
  onUnread,
  onOpen,
}: WatcherOptions) {
  const controller = new AbortController();
  const { signal } = controller;
  const scope = `${encodeURIComponent(userId)}:${encodeURIComponent(accountId)}`;
  const lockName = `remail:new-mail:${scope}`;
  const stateKey = `remail:new-mail-state:v1:${scope}`;
  const focusKey = `remail:new-mail-focus:v1:${scope}`;
  const startedKey = `${session}:${scope}`;
  let memory: StoredNewMail | null = null;
  let focusMemory = 0;

  function readState() {
    return parseStoredNewMail(readItem(stateKey), session) ?? memory;
  }

  function lastFocusedAt() {
    const at = Math.max(focusMemory, Number(readItem(focusKey)) || 0);
    return Math.min(at, Date.now());
  }

  function recentlyFocused() {
    return (
      document.hasFocus() || Date.now() - lastFocusedAt() < FOCUS_RECHECK_MS
    );
  }

  function recordFocus() {
    focusMemory = Date.now();
    writeItem(focusKey, String(focusMemory));
  }

  function heartbeat() {
    if (document.hasFocus()) recordFocus();
  }

  function onStorage(event: StorageEvent) {
    if (event.key !== stateKey) return;
    const state = parseStoredNewMail(event.newValue, session);
    if (state) onUnread(state.unread);
  }

  async function check(previous: StoredNewMail | null) {
    try {
      const params = new URLSearchParams({
        account: accountId,
        folder: "inbox",
        limit: String(PAGE_LIMIT),
      });
      const response = await fetch(`/api/mail/threads?${params}`, {
        cache: "no-store",
        signal,
      });
      // A different tab may have changed the session, even on the first poll.
      if (!response.ok || response.headers.get("X-Remail-User-Id") !== userId) {
        return false;
      }
      const page = (await response.json()) as ThreadListPage;
      const deviceNow = Date.now();
      // Message dates come from the server, and the device clock may be off.
      const now = Date.parse(response.headers.get("date") ?? "") || deviceNow;
      const { state, arrived } = detectNewMail(previous, page, {
        now,
        seenThrough: lastFocusedAt() + (now - deviceNow) - FOCUS_GRACE_MS,
      });
      if (signal.aborted) return false;
      memory = { ...state, session, polledAt: Date.now(), unread: page.unread };
      // Save first: a crash may lose a notification but never repeats one.
      writeItem(stateKey, JSON.stringify(memory));
      onUnread(page.unread);
      if (!recentlyFocused()) {
        for (const notice of newMailNotices(arrived)) show(notice, onOpen);
      }
      return true;
    } catch {
      return false;
    }
  }

  async function lead(firstLoad: boolean) {
    let failures = 0;
    while (!signal.aborted) {
      // Ignore an earlier visit until a verified baseline can replace it.
      const state = firstLoad ? null : readState();
      const remaining = state
        ? Math.min(POLL_MS, POLL_MS - (Date.now() - state.polledAt))
        : 0;
      if (remaining > 0) {
        await sleep(remaining, signal);
      } else if (state && recentlyFocused()) {
        await sleep(FOCUS_RECHECK_MS, signal);
      } else {
        if (await check(state)) {
          firstLoad = false;
          started.add(startedKey);
          failures = 0;
        } else {
          failures += 1;
        }
        await sleep(Math.min(POLL_MS * 2 ** failures, MAX_BACKOFF_MS), signal);
      }
    }
  }

  async function run(previous: Promise<unknown>) {
    await previous;
    if (signal.aborted) return;
    const led = await navigator.locks.request(
      lockName,
      { ifAvailable: true },
      async (lock) => {
        if (!lock) return false;
        await lead(!started.has(startedKey));
        return true;
      },
    );
    if (led || signal.aborted) return;
    started.add(startedKey);
    await navigator.locks.request(lockName, { signal }, () => lead(false));
  }

  heartbeat();
  const interval = window.setInterval(heartbeat, FOCUS_HEARTBEAT_MS);
  window.addEventListener("focus", heartbeat);
  window.addEventListener("blur", recordFocus);
  window.addEventListener("pagehide", heartbeat);
  window.addEventListener("storage", onStorage);
  // Aborting a queued lock request rejects it.
  released = run(released).catch(() => undefined);

  return () => {
    heartbeat();
    controller.abort();
    window.clearInterval(interval);
    window.removeEventListener("focus", heartbeat);
    window.removeEventListener("blur", recordFocus);
    window.removeEventListener("pagehide", heartbeat);
    window.removeEventListener("storage", onStorage);
  };
}

function show(notice: NewMailNotice, onOpen: WatcherOptions["onOpen"]) {
  const notification = new Notification(notice.title, {
    body: notice.body,
    icon: "/logo.png",
    tag: notice.tag,
  });
  notification.onclick = () => {
    window.focus();
    notification.close();
    onOpen(notice.threadId);
  };
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = window.setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

function readItem(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeItem(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // The copy in memory still covers this tab.
  }
}
