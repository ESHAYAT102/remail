import assert from "node:assert/strict";
import test from "node:test";
import {
  LATE_ARRIVAL_MS,
  detectNewMail,
  newMailNotices,
  parseStoredNewMail,
} from "./new-mail.ts";
import { startNewMailWatcher } from "./new-mail-watcher.ts";

const MINUTE = 60_000;
const NOW = Date.parse("2026-01-01T12:00:00.000Z");

test("the watcher checks the account on every response before reading or storing mail", async (t) => {
  const stored = new Map();
  const queued = [];
  const unread = [];
  const responses = [
    ["another-user", "foreign-first", 91],
    ["watcher-user", "mine", 1],
    [null, "missing-header", 92],
    ["another-user", "foreign-later", 93],
  ];
  let decoded = 0;
  const mocks = {
    document: { hasFocus: () => false },
    navigator: { locks: { request: (_name, _options, run) => run({}) } },
    window: {
      localStorage: {
        getItem: (key) => stored.get(key),
        setItem: (key, value) => stored.set(key, value),
      },
      setTimeout: (run) => queued.push(run),
      clearTimeout() {},
      setInterval() {},
      clearInterval() {},
      addEventListener() {},
      removeEventListener() {},
    },
  };
  for (const [key, value] of Object.entries(mocks)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  let now = NOW;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    assert.equal(options.cache, "no-store");
    const [user, id, unread] = responses.shift();
    return {
      ok: true,
      headers: new Headers(user ? { "X-Remail-User-Id": user } : {}),
      async json() {
        decoded += 1;
        return { ...page([thread(id, now)]), unread };
      },
    };
  });
  const stop = startNewMailWatcher({
    userId: "watcher-user", accountId: "hosted", session: "test",
    onUnread: (count) => unread.push(count),
    onOpen: () => assert.fail("unexpected notification"),
  });
  try {
    await new Promise(setImmediate);
    assert.equal(stored.size, 0);
    for (let poll = 0; poll < 3; poll++) {
      now += 5 * MINUTE;
      queued.shift()();
      await new Promise(setImmediate);
    }
    assert.equal(responses.length, 0);
    assert.equal(decoded, 1);
    assert.deepEqual(unread, [1]);
    assert.match([...stored.values()][0], /"mine"/);
    assert.doesNotMatch([...stored.values()][0], /foreign|missing-header/);
  } finally {
    stop();
  }
});

function thread(id, at, unread = true, extra = {}) {
  return {
    id,
    date: new Date(at).toISOString(),
    unread,
    from: { name: "Ana", email: "ana@example.com" },
    subject: `Subject ${id}`,
    ...extra,
  };
}

function page(threads, hasMore = false) {
  return { threads, hasMore };
}

function ids(result) {
  return result.arrived.map((item) => item.id);
}

test("treats the first page as a baseline", () => {
  const first = detectNewMail(null, page([thread("a", NOW - 1000)]), { now: NOW });
  assert.deepEqual(ids(first), []);
  const second = detectNewMail(first.state, page([thread("a", NOW - 1000)]), {
    now: NOW + MINUTE,
  });
  assert.deepEqual(ids(second), []);
});

test("reports new unread mail once, oldest first", () => {
  const { state } = detectNewMail(null, page([]), { now: NOW });
  const inbox = page([thread("b", NOW + 20_000), thread("a", NOW + 10_000)]);
  const next = detectNewMail(state, inbox, { now: NOW + MINUTE });
  assert.deepEqual(ids(next), ["a", "b"]);
  const again = detectNewMail(next.state, inbox, { now: NOW + 2 * MINUTE });
  assert.deepEqual(ids(again), []);
});

test("reports a reply in a known conversation, including an unread one", () => {
  const { state } = detectNewMail(
    null,
    page([thread("recent", NOW - 1000), thread("old", NOW - 90 * MINUTE, false)]),
    { now: NOW },
  );
  const next = detectNewMail(
    state,
    page([thread("old", NOW + 20_000), thread("recent", NOW + 10_000)]),
    { now: NOW + MINUTE },
  );
  assert.deepEqual(ids(next), ["recent", "old"]);
});

test("ignores existing mail that is marked unread", () => {
  const { state } = detectNewMail(
    null,
    page([thread("recent", NOW - 1000, false), thread("old", NOW - 90 * MINUTE, false)]),
    { now: NOW },
  );
  const next = detectNewMail(
    state,
    page([thread("recent", NOW - 1000), thread("old", NOW - 90 * MINUTE)]),
    { now: NOW + MINUTE },
  );
  assert.deepEqual(ids(next), []);
});

test("ignores mail that was read when it was first seen and marked unread later", () => {
  const { state } = detectNewMail(null, page([]), { now: NOW });
  const read = detectNewMail(state, page([thread("a", NOW + 1000, false)]), {
    now: NOW + MINUTE,
  });
  const unread = detectNewMail(read.state, page([thread("a", NOW + 1000)]), {
    now: NOW + 2 * MINUTE,
  });
  assert.deepEqual([...ids(read), ...ids(unread)], []);
});

test("ignores older mail moved into an empty Inbox", () => {
  const { state } = detectNewMail(null, page([]), { now: NOW });
  const next = detectNewMail(state, page([thread("a", NOW - 60 * MINUTE)]), {
    now: NOW + MINUTE,
  });
  assert.deepEqual(ids(next), []);
});

test("reports mail stored shortly after it was received", () => {
  const { state } = detectNewMail(null, page([thread("a", NOW)]), { now: NOW });
  const next = detectNewMail(
    state,
    page([thread("a", NOW), thread("late", NOW - LATE_ARRIVAL_MS / 2)]),
    { now: NOW + MINUTE },
  );
  assert.deepEqual(ids(next), ["late"]);
});

test("ignores mail that arrived while the reader was looking at Remail", () => {
  const { state } = detectNewMail(null, page([]), { now: NOW });
  const inbox = page([thread("after", NOW + 40_000), thread("seen", NOW + 10_000)]);
  const next = detectNewMail(state, inbox, {
    now: NOW + MINUTE,
    seenThrough: NOW + 30_000,
  });
  assert.deepEqual(ids(next), ["after"]);
  const later = detectNewMail(next.state, inbox, { now: NOW + 2 * MINUTE });
  assert.deepEqual(ids(later), []);
});

test("does not report recent mail that starts beyond the first page", () => {
  const { state } = detectNewMail(null, page([thread("a", NOW - 1000)], true), {
    now: NOW,
  });
  const next = detectNewMail(
    state,
    page([thread("a", NOW - 1000), thread("hidden", NOW - 2000)]),
    { now: NOW + MINUTE },
  );
  assert.deepEqual(ids(next), []);
});

test("reports mail received during a long gap between checks", () => {
  const { state } = detectNewMail(null, page([]), { now: NOW });
  const next = detectNewMail(state, page([thread("a", NOW + 60 * MINUTE)]), {
    now: NOW + 480 * MINUTE,
  });
  assert.deepEqual(ids(next), ["a"]);
});

test("forgets threads once they are too old to be new", () => {
  const first = detectNewMail(null, page([thread("a", NOW - 1000)]), { now: NOW });
  assert.deepEqual(Object.keys(first.state.seen), ["a"]);
  const next = detectNewMail(first.state, page([thread("a", NOW - 1000)]), {
    now: NOW + 30 * MINUTE,
  });
  assert.deepEqual(next.state.seen, {});
});

test("stored state is valid only for the same session", () => {
  const stored = { session: "s1", floor: 1, seen: { a: 2 }, polledAt: 3, unread: 4 };
  const raw = JSON.stringify(stored);
  assert.deepEqual(parseStoredNewMail(raw, "s1"), stored);
  assert.equal(parseStoredNewMail(raw, "s2"), null);
  assert.equal(parseStoredNewMail(null, "s1"), null);
  assert.equal(parseStoredNewMail("{", "s1"), null);
  assert.equal(parseStoredNewMail("null", "s1"), null);
  assert.equal(
    parseStoredNewMail(JSON.stringify({ ...stored, seen: { a: "x" } }), "s1"),
    null,
  );
});

test("announces a few conversations separately and more together", () => {
  const few = newMailNotices([
    thread("a", NOW),
    thread("b", NOW, true, { from: { name: "", email: "b@example.com" }, subject: "" }),
  ]);
  assert.deepEqual(
    few.map(({ title, body, threadId }) => [title, body, threadId]),
    [
      ["Ana", "Subject a", "a"],
      ["b@example.com", "(no subject)", "b"],
    ],
  );
  const many = newMailNotices(["a", "b", "c", "d"].map((id) => thread(id, NOW)));
  assert.equal(many.length, 1);
  assert.equal(many[0].title, "4 conversations with new mail");
  assert.equal(many[0].threadId, null);
});
