import assert from "node:assert/strict";
import test from "node:test";
import {
  applyRecentChangesToThread,
  applyRecentThreadChanges,
  beginMailboxRequest,
  beginMailboxRefresh,
  confirmMailboxRefresh,
  endMailboxRefresh,
  keepListAge,
  overlapsSave,
  pendingUnreadCounts,
  saveThreadAction,
} from "./thread-state.ts";

const ok = async () => ({ ok: true });
const fails = async () => ({ ok: false });
const archive = { type: "archive" };
const toInbox = { type: "move", destination: "inbox" };
const read = { type: "unread", unread: false };
const unread = { type: "unread", unread: true };
const file = {
  type: "collection",
  collectionId: "work",
  selected: true,
  removeFromList: true,
};
const thread = (patch = {}) => ({
  id: "t1",
  folder: "inbox",
  unread: true,
  date: "2026-12-22T10:00:00.000Z",
  messageCount: 1,
  ...patch,
});
const reply = (patch = {}) =>
  thread({ date: "2026-12-22T11:00:00.000Z", messageCount: 2, ...patch });
const ids = (list) => list.map((item) => item.id);
const list = (account, view, rows, options) =>
  applyRecentThreadChanges(account, view, rows, options);

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Data requested after every earlier save finished. */
function freshCounts() {
  beginMailboxRefresh();
  const counts = {};
  overlapsSave("none", counts);
  endMailboxRefresh();
  return counts;
}

test("an archived thread is hidden from the same list until a reply arrives", async () => {
  const rows = [thread()];
  list("a1", "inbox", rows);
  await saveThreadAction("a1", "inbox", rows[0], archive, ok);
  assert.deepEqual(list("a1", "inbox", rows), []);
  assert.deepEqual(list("a1", "inbox", [reply()]), [reply()]);
  // An older list delivered after the reply still cannot bring it back.
  assert.deepEqual(list("a1", "inbox", [thread()]), []);
});

test("a read thread becomes unread again when a reply arrives", async () => {
  await saveThreadAction("a2", "inbox", thread(), read, ok);
  assert.equal(list("a2", "inbox", [thread()])[0].unread, false);
  assert.equal(list("a2", "inbox", [reply()])[0].unread, true);
});

test("post-save refresh retires read overrides even when the affected row is absent", async (t) => {
  t.mock.method(Date, "now", () => now);
  let now = 100_000;
  const account = "cross-tab";
  const rows = [thread()];
  const oldRequest = beginMailboxRequest();
  await saveThreadAction(account, "inbox", rows[0], read, ok);
  assert.equal(list(account, "inbox", keepListAge(rows, oldRequest))[0].unread, false);
  const cachedRows = [thread()];
  assert.equal(list(account, "inbox", cachedRows)[0].unread, false);

  now += 6000;
  const counts = freshCounts();
  confirmMailboxRefresh(account, counts);
  assert.deepEqual(pendingUnreadCounts(account, counts), {});
  // Another tab marked it unread without changing the thread's date or count.
  assert.equal(list(account, "inbox", [thread()])[0].unread, true);
  assert.equal(applyRecentChangesToThread(account, thread()).unread, true);
  assert.equal(list(account, "inbox", keepListAge([thread()], oldRequest))[0].unread, false);
  assert.equal(list(account, "inbox", cachedRows)[0].unread, false);
});

test("hover read followed by archive only decrements the Inbox badge until refresh", async () => {
  const account = "hover-archive";
  const counts = freshCounts();
  const rows = [thread()];
  const oldRequest = beginMailboxRequest();
  const readSave = saveThreadAction(account, "inbox", rows[0], read, ok);
  const archiveSave = saveThreadAction(account, "inbox", rows[0], archive, ok);
  assert.deepEqual(pendingUnreadCounts(account, counts), { inbox: -1, smart: -1 });
  await Promise.all([readSave, archiveSave]);
  assert.deepEqual(list(account, "inbox", keepListAge(rows, oldRequest)), []);

  const refreshed = freshCounts();
  confirmMailboxRefresh(account, refreshed);
  assert.deepEqual(pendingUnreadCounts(account, refreshed), {});
  assert.deepEqual(list(account, "inbox", [reply()]), [reply()]);
});

test("reading a thread after a reply does not revive an older archive", async () => {
  await saveThreadAction("a3", "inbox", thread(), archive, ok);
  const [shown] = list("a3", "inbox", [reply()]);
  await saveThreadAction("a3", "inbox", shown, read, ok);
  const [current] = list("a3", "inbox", [reply()]);
  assert.equal(current.id, "t1");
  assert.equal(current.unread, false);
});

test("a failed unarchive leaves the earlier archive in effect", async () => {
  await saveThreadAction("a4", "inbox", thread(), archive, ok);
  await assert.rejects(
    saveThreadAction("a4", "archived", thread({ folder: "archived" }), toInbox, fails),
  );
  assert.deepEqual(list("a4", "inbox", [thread()]), []);
});

test("an older failed save does not undo a newer one, and saves stay in order", async () => {
  const first = deferred();
  const sent = [];
  const older = saveThreadAction("a5", "inbox", thread(), read, async () => {
    sent.push("read");
    return first.promise;
  });
  const newer = saveThreadAction("a5", "inbox", thread(), archive, async () => {
    sent.push("archive");
    return { ok: true };
  });
  assert.deepEqual(sent, ["read"]);
  first.resolve({ ok: false });
  await assert.rejects(older);
  await newer;
  assert.deepEqual(sent, ["read", "archive"]);
  assert.deepEqual(list("a5", "inbox", [thread()]), []);
});

test("moving on to a custom folder replaces an earlier move", async () => {
  await saveThreadAction("a6", "archived", thread({ folder: "archived" }), toInbox, ok);
  await saveThreadAction("a6", "inbox", thread(), file, ok);
  const filed = thread({ folder: "collection:work" });
  assert.deepEqual(list("a6", "collection:work", [filed]), [filed]);
  assert.deepEqual(list("a6", "inbox", [thread()]), []);
});

test("a search that matches part of a thread is not mistaken for a reply", async () => {
  list("a7", "inbox", [thread({ messageCount: 3 })]);
  const match = thread({ date: "2026-12-20T10:00:00.000Z", messageCount: 1 });
  list("a7", "inbox", [match], { query: { q: "invoice" } });
  await saveThreadAction("a7", "inbox", match, archive, ok);
  assert.deepEqual(list("a7", "inbox", [thread({ messageCount: 3 })]), []);
});

test("read threads leave unread-only lists", async () => {
  await saveThreadAction("a8", "inbox", thread(), read, ok);
  assert.deepEqual(list("a8", "smart", [thread()]), []);
  assert.deepEqual(list("a8", "inbox", [thread()], { query: { unread: true } }), []);
  assert.deepEqual(list("a8", "inbox", [thread()], { query: { q: "is:unread" } }), []);
  assert.equal(list("a8", "inbox", [thread()]).length, 1);
});

test("Sent and searches of every folder keep moved threads and show their folder", async () => {
  await saveThreadAction("a9", "sent", thread(), archive, ok);
  for (const [view, query] of [
    ["sent", undefined],
    ["inbox", { q: "in:anywhere invoice" }],
  ]) {
    const [row] = list("a9", view, [thread()], { query });
    assert.equal(row.folder, "archived");
  }
  assert.deepEqual(list("a9", "inbox", [thread()]), []);
  // A thread that was already elsewhere is not hidden by unrelated changes.
  const other = thread({ id: "t2", folder: "trash" });
  assert.deepEqual(
    list("a9", "inbox", [other], { query: { q: "in:anywhere" } }),
    [other],
  );
});

test("actions send the thread's real folder", async () => {
  const bodies = [];
  const request = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return { ok: true };
  };
  await saveThreadAction("a10", "sent", thread(), archive, request);
  await saveThreadAction("a10", "smart", thread({ id: "smart", folder: undefined }), archive, request);
  // An open conversation can report the folder of an unsent draft.
  await saveThreadAction("a10", "inbox", thread({ id: "draft", folder: "drafts" }), archive, request);
  assert.deepEqual(bodies.map((body) => body.fromFolder), ["inbox", "inbox", "inbox"]);
});

test("a moved-back thread reappears in a list that no longer contains it", async () => {
  const older = thread({ id: "old", date: "2026-12-21T10:00:00.000Z" });
  const newer = thread({ id: "new", date: "2026-12-23T10:00:00.000Z" });
  const rows = [newer, older];
  const firstRow = [newer];
  list("a11", "inbox", rows);
  list("a11", "inbox", firstRow);
  await saveThreadAction("a11", "archived", thread({ folder: "archived" }), toInbox, ok);
  const options = { restore: true };
  assert.deepEqual(ids(list("a11", "inbox", rows, options)), ["new", "t1", "old"]);
  assert.deepEqual(ids(list("a11", "inbox", rows, { ...options, query: { q: "x" } })), ["new", "old"]);
  // Beyond the loaded rows it would appear in the wrong place.
  assert.deepEqual(ids(list("a11", "inbox", firstRow, { ...options, hasMore: true })), ["new"]);
  // A newer list is the authority.
  assert.deepEqual(ids(list("a11", "inbox", [newer, older], options)), ["new", "old"]);
});

test("an open conversation shows its recent changes without being hidden", async () => {
  await saveThreadAction("a12", "inbox", thread(), archive, ok);
  await saveThreadAction("a12", "inbox", thread(), read, ok);
  const current = applyRecentChangesToThread("a12", thread());
  assert.equal(current.folder, "archived");
  assert.equal(current.unread, false);
  assert.equal(applyRecentChangesToThread("a12", reply()).unread, true);
});

test("badges follow a change until newer counts include it", async () => {
  const save = deferred();
  const before = freshCounts();
  const done = saveThreadAction("b1", "inbox", thread(), archive, () => save.promise);
  assert.deepEqual(pendingUnreadCounts("b1", before), {
    inbox: -1,
    smart: -1,
    archived: 1,
  });

  // This refresh starts before the save finishes, so it may miss the save.
  beginMailboxRefresh();
  save.resolve({ ok: true });
  await done;
  const during = {};
  assert.equal(overlapsSave("b1", during), true);
  endMailboxRefresh();

  const after = freshCounts();
  assert.equal(overlapsSave("b1", after), false);
  assert.deepEqual(pendingUnreadCounts("b1", after), {});
  assert.equal(pendingUnreadCounts("b1", before).inbox, -1);
});

test("a failed save restores badges and the list", async () => {
  const counts = freshCounts();
  await assert.rejects(saveThreadAction("b2", "inbox", thread(), archive, fails));
  assert.deepEqual(pendingUnreadCounts("b2", counts), {});
  assert.deepEqual(list("b2", "inbox", [thread()]), [thread()]);
});

test("badges count the real folder and ignore read threads", async () => {
  const counts = freshCounts();
  await saveThreadAction("b3", "sent", thread({ folder: "collection:work" }), read, ok);
  assert.deepEqual(pendingUnreadCounts("b3", counts), { "collection:work": -1 });
  await saveThreadAction(
    "b3",
    "sent",
    thread({ id: "t2", unread: false }),
    archive,
    ok,
  );
  assert.deepEqual(pendingUnreadCounts("b3", counts), { "collection:work": -1 });
  await saveThreadAction("b3", "inbox", thread({ id: "t3", unread: false }), unread, ok);
  assert.equal(pendingUnreadCounts("b3", counts).inbox, 1);
});

test("Sent and searches of every folder drop threads moved to Spam or Trash", async () => {
  const toTrash = { type: "move", destination: "trash" };
  await saveThreadAction("a13", "sent", thread({ folder: "sent" }), toTrash, ok);
  const stale = thread({ folder: "sent" });
  assert.deepEqual(list("a13", "sent", [stale]), []);
  assert.deepEqual(list("a13", "inbox", [stale], { query: { q: "in:anywhere" } }), []);
  // Quoted, it is ordinary text and the search stays in one folder.
  await saveThreadAction("a13", "inbox", thread({ id: "t2" }), archive, ok);
  assert.deepEqual(
    list("a13", "inbox", [thread({ id: "t2" })], { query: { q: '"in:anywhere"' } }),
    [],
  );
});

test("browsing from an unread list keeps threads that were just read", async () => {
  await saveThreadAction("a14", "smart", thread(), read, ok);
  assert.deepEqual(list("a14", "smart", [thread()]), []);
  assert.deepEqual(ids(list("a14", "smart", [thread()], { keepRead: true })), ["t1"]);
  await saveThreadAction("a14", "smart", thread(), archive, ok);
  assert.deepEqual(list("a14", "smart", [thread()], { keepRead: true }), []);
});
