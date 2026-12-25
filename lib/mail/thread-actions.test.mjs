import assert from "node:assert/strict";
import test from "node:test";
import { createThreadActions } from "./thread-actions.ts";
import {
  applyRecentThreadChanges,
  beginMailboxRequest,
  keepListAge,
  pendingUnreadCounts,
  saveThreadAction,
} from "./thread-state.ts";

const archive = { type: "archive" };
const read = { type: "unread", unread: false };
const toTrash = { type: "move", destination: "trash" };
const names = { archived: "Archived", inbox: "Inbox", trash: "Trash" };
const thread = (id = "t1", patch = {}) => ({
  id,
  folder: "inbox",
  unread: true,
  date: "2026-12-22T10:00:00.000Z",
  messageCount: 1,
  ...patch,
});

function setup(accountId) {
  const sent = [];
  let respond = () => true;
  let settled = 0;
  const request = async (url, init) => {
    const id = url.match(/threads\/([^?]+)/)[1];
    const body = JSON.parse(init.body);
    sent.push({ id, ...body });
    return { ok: await respond(id, body) };
  };
  const actions = createThreadActions({
    save: (account, view, item, action, _fetch, options) =>
      saveThreadAction(account, view, item, action, request, options),
    onSettled: () => {
      settled += 1;
    },
  });
  const counts = {};
  pendingUnreadCounts(accountId, counts);
  return {
    actions,
    sent,
    run: (threads, action, patch = {}) =>
      actions.run({
        accountId,
        view: "inbox",
        threads,
        action,
        folderName: (folder) => names[folder] ?? folder,
        ...patch,
      }),
    respondWith: (next) => {
      respond = next;
    },
    settled: () => settled,
    counts: () => pendingUnreadCounts(accountId, counts),
    inbox: (rows) =>
      applyRecentThreadChanges(accountId, "inbox", rows).map((item) => item.id),
  };
}

test("hover read then archive removes the row before either PATCH completes", async () => {
  const app = setup("read-then-archive");
  const rows = [thread()];
  let releaseRead;
  let releaseArchive;
  let archiveStarted;
  const started = new Promise((resolve) => { archiveStarted = resolve; });
  app.respondWith((id, body) => {
    if (id === "other") return true;
    if (body.unread === false) {
      return new Promise((resolve) => { releaseRead = resolve; });
    }
    archiveStarted();
    return new Promise((resolve) => { releaseArchive = resolve; });
  });
  const reading = app.run(rows, read);
  const stale = keepListAge([thread()], beginMailboxRequest());
  const archiving = app.run(rows, archive);
  assert.deepEqual(app.inbox(stale), []);
  assert.deepEqual(app.counts(), { inbox: -1, smart: -1 });
  assert.deepEqual(app.sent.map((item) => item.id), ["t1"]);
  await app.run([thread("other")], read);
  releaseRead(true);
  await started;
  assert.equal(app.sent.at(-1).action, "archive");
  assert.deepEqual(app.inbox(stale), []);
  releaseArchive(true);
  await Promise.all([reading, archiving]);
  assert.deepEqual(app.inbox(stale), []);
});

test("a delayed failed read leaves a successful archive unread", async () => {
  const app = setup("failed-read-then-archive");
  let releaseRead;
  app.respondWith((_id, body) => body.unread === false
    ? new Promise((resolve) => { releaseRead = resolve; })
    : true);
  const rows = [thread()];
  const reading = app.run(rows, read);
  const archiving = app.run(rows, archive);
  releaseRead(false);
  assert.equal((await reading).failed, 1);
  assert.equal((await archiving).failed, 0);
  assert.deepEqual(app.inbox(rows), []);
  assert.deepEqual(app.counts(), { inbox: -1, smart: -1, archived: 1 });
  assert.match(app.actions.getState().error, /Unable to update/);
});

test("a failed archive restores the row without reverting its successful read", async () => {
  const account = "failed-archive-after-read";
  const app = setup(account);
  let releaseRead;
  app.respondWith((_id, body) => body.unread === false
    ? new Promise((resolve) => { releaseRead = resolve; })
    : false);
  const rows = [thread()];
  const reading = app.run(rows, read);
  const archiving = app.run(rows, archive);
  assert.deepEqual(app.inbox(rows), []);
  releaseRead(true);
  assert.equal((await reading).failed, 0);
  assert.equal((await archiving).failed, 1);
  assert.equal(applyRecentThreadChanges(account, "inbox", rows)[0].unread, false);
  assert.deepEqual(app.counts(), { inbox: -1, smart: -1 });
  assert.match(app.actions.getState().error, /Unable to archive/);
});

test("a reply observed before a queued archive is sent stays unread in Inbox", async () => {
  const app = setup("reply-before-archive");
  let releaseRead;
  app.respondWith(() => new Promise((resolve) => { releaseRead = resolve; }));
  const rows = [thread()];
  const reading = app.run(rows, read);
  const archiving = app.run(rows, archive);
  const reply = thread("t1", { date: "2026-12-22T12:00:00.000Z", messageCount: 2 });
  assert.deepEqual(app.inbox([reply]), ["t1"]);
  releaseRead(true);
  await Promise.all([reading, archiving]);
  assert.equal(app.sent.length, 1);
  assert.match(app.actions.getState().notice.message, /new reply/);
  assert.equal(app.actions.canUndo(), false);
});

test("retry cannot overwrite a newer read intent", async () => {
  const app = setup("retry-superseded-read");
  let releaseRead;
  app.respondWith((_id, body) => body.unread === false
    ? new Promise((resolve) => { releaseRead = resolve; })
    : true);
  const rows = [thread()];
  const reading = app.run(rows, read);
  const markingUnread = app.run(rows, { type: "unread", unread: true });
  releaseRead(false);
  await Promise.all([reading, markingUnread]);
  await app.actions.retry();
  assert.deepEqual(app.sent.map((item) => item.unread), [false, true]);
  assert.equal(app.actions.getState().error, null);
});

test("archives at once, then undoes the folder and badges", async () => {
  const app = setup("u1");
  const rows = [thread()];
  const running = app.run(rows, archive);
  assert.deepEqual(app.inbox(rows), []);
  assert.deepEqual(app.actions.getState().notice, {
    id: 1,
    message: "Conversation archived.",
    visible: true,
    canUndo: true,
    busy: false,
  });
  assert.equal(app.counts().inbox, -1);
  await running;

  await app.actions.undo();
  assert.deepEqual(app.sent.at(-1), {
    id: "t1",
    action: "move",
    destination: "inbox",
    fromFolder: "archived",
  });
  assert.deepEqual(app.inbox(rows), ["t1"]);
  assert.deepEqual(app.counts(), { inbox: 0, smart: 0, archived: 0 });
  assert.equal(app.actions.getState().notice.visible, false);
  assert.equal(app.actions.getState().notice.message, "Conversation moved back.");
  assert.equal(app.settled(), 2);
});

test("undoes a bulk move to each thread's own folder", async () => {
  const app = setup("u2");
  await app.run(
    [
      thread("a"),
      thread("b", { folder: "archived" }),
      thread("c", { folder: "collection:work" }),
      thread("d", { folder: "trash" }),
    ],
    toTrash,
    { view: "sent" },
  );
  assert.equal(app.sent.length, 3);
  assert.equal(
    app.actions.getState().notice.message,
    "3 conversations moved to Trash.",
  );
  await app.actions.undo();
  assert.deepEqual(
    app.sent.slice(3).map(({ id, action, destination, collectionId }) => [
      id,
      action,
      destination ?? collectionId,
    ]),
    [
      ["a", "move", "inbox"],
      ["b", "archive", undefined],
      ["c", "collection", "work"],
    ],
  );
});

test("a failed action rolls back, says so and can be retried", async () => {
  const app = setup("u3");
  const rows = [thread("t1", { subject: "Invoice 12" })];
  app.respondWith(() => false);
  assert.deepEqual(await app.run(rows, archive), { total: 1, failed: 1 });
  assert.deepEqual(app.inbox(rows), ["t1"]);
  assert.equal(app.counts().inbox, undefined);
  assert.equal(app.actions.canUndo(), false);
  assert.equal(
    app.actions.getState().error,
    "Unable to archive “Invoice 12”. Check your connection and try again.",
  );
  app.respondWith(() => true);
  await app.actions.retry();
  assert.equal(app.actions.getState().error, null);
  assert.deepEqual(app.inbox(rows), []);
});

test("a partly failed bulk action only undoes what was saved", async () => {
  const app = setup("u4");
  app.respondWith((id) => id !== "b");
  await app.run([thread("a"), thread("b")], archive);
  assert.equal(app.actions.getState().notice.message, "Conversation archived.");
  assert.match(app.actions.getState().error, /^Unable to archive the conversation/);
  await app.actions.undo();
  assert.deepEqual(app.sent.slice(2).map((item) => item.id), ["a"]);
});

test("a failed undo keeps the thread archived and can be retried", async () => {
  const app = setup("u5");
  const rows = [thread()];
  await app.run(rows, archive);
  app.respondWith(() => false);
  await app.actions.undo();
  assert.deepEqual(app.inbox(rows), []);
  assert.deepEqual(app.counts(), { inbox: -1, smart: -1, archived: 1 });
  assert.match(app.actions.getState().error, /move the conversation back/);
  app.respondWith(() => true);
  await app.actions.retry();
  assert.deepEqual(app.inbox(rows), ["t1"]);
  assert.equal(app.actions.getState().notice.message, "Conversation moved back.");
});

test("undo restores the row before the original move finishes and skips a failed save", async () => {
  const app = setup("u6");
  let finish;
  app.respondWith(() => new Promise((resolve) => { finish = resolve; }));
  let returned = false;
  const rows = [thread()];
  const running = app.run(rows, archive, {
    onUndo: () => {
      returned = true;
    },
  });
  assert.deepEqual(app.inbox(rows), []);
  const undoing = app.actions.undo();
  assert.equal(returned, true);
  assert.equal(app.actions.canUndo(), false);
  assert.deepEqual(app.inbox(rows), ["t1"]);
  finish(false);
  await Promise.all([running, undoing]);
  assert.equal(app.sent.length, 1);
  assert.deepEqual(app.inbox([thread()]), ["t1"]);
});

test("undo restores the real source when an earlier move failed", async () => {
  const app = setup("undo-rebased-source");
  let releaseFirst;
  app.respondWith((_id, body) => body.action === "archive"
    ? new Promise((resolve) => { releaseFirst = resolve; })
    : true);
  const rows = [thread()];
  const first = app.run(rows, archive);
  const second = app.run(rows, toTrash);
  const undoing = app.actions.undo();
  releaseFirst(false);
  await Promise.all([first, second, undoing]);
  assert.deepEqual(app.sent.map(({ action, destination, fromFolder }) => [action, destination, fromFolder]), [
    ["archive", undefined, "inbox"],
    ["move", "trash", "inbox"],
    ["move", "inbox", "trash"],
  ]);
  assert.deepEqual(app.inbox(rows), ["t1"]);
  assert.equal(app.counts().inbox, 0);
});

test("a reply observed while undo is queued cancels the inverse move", async () => {
  const app = setup("reply-during-undo");
  let releaseMove;
  app.respondWith(() => new Promise((resolve) => { releaseMove = resolve; }));
  const rows = [thread("t1", { folder: "archived" })];
  const moving = app.run(rows, { type: "move", destination: "inbox" }, { view: "archived" });
  const undoing = app.actions.undo();
  const reply = thread("t1", { date: "2026-12-22T12:00:00.000Z", messageCount: 2 });
  assert.deepEqual(app.inbox([reply]), ["t1"]);
  releaseMove(true);
  await Promise.all([moving, undoing]);
  assert.equal(app.sent.length, 1);
  assert.match(app.actions.getState().notice.message, /new reply/);
});

test("undo does not hide a reply that arrived in the meantime", async () => {
  const app = setup("u7");
  await app.run(
    [thread("t1", { folder: "archived" })],
    { type: "move", destination: "inbox" },
    { view: "archived" },
  );
  const reply = thread("t1", { date: "2026-12-22T12:00:00.000Z", messageCount: 2 });
  assert.deepEqual(app.inbox([reply]), ["t1"]);
  await app.actions.undo();
  assert.equal(app.sent.length, 1);
  assert.match(app.actions.getState().notice.message, /new reply/);
});

test("a second action replaces Undo, and earlier failures stay visible", async () => {
  const app = setup("u8");
  let finish;
  app.respondWith((id) =>
    id === "a" ? new Promise((resolve) => { finish = resolve; }) : true,
  );
  const first = app.run([thread("a")], archive);
  await app.run([thread("b")], archive);
  finish(false);
  await first;
  assert.equal(app.actions.canUndo(), true);
  assert.ok(app.actions.getState().error);
  await app.actions.undo();
  assert.equal(app.sent.at(-1).id, "b");
});

test("does not offer Undo when the server cannot restore the folder", async () => {
  const app = setup("u9");
  await app.run([thread("t1", { folder: "sent" })], archive, { view: "sent" });
  assert.equal(app.actions.getState().notice.visible, true);
  assert.equal(app.actions.canUndo(), false);
});

test("read changes show no notice, and silent ones report nothing", async () => {
  const app = setup("u10");
  await app.run([thread()], { type: "unread", unread: false });
  assert.equal(app.actions.getState().notice.visible, false);
  app.respondWith(() => false);
  await app.run([thread("t2")], { type: "unread", unread: false }, { silent: true });
  assert.equal(app.actions.getState().error, null);
});

test("moves only threads that can go to Inbox, and never drafts", async () => {
  const app = setup("u11");
  const mixed = [
    thread("a", { folder: "archived" }),
    thread("b", { folder: "sent" }),
    thread("c", { folder: "drafts" }),
  ];
  await app.run(mixed, { type: "move", destination: "inbox" }, { view: "sent" });
  assert.deepEqual(app.sent.map((item) => item.id), ["a"]);
  await app.run([mixed[2]], archive, { view: "drafts" });
  assert.equal(app.sent.length, 1);
});

test("shortens a long subject in an error", async () => {
  const app = setup("u12");
  app.respondWith(() => false);
  await app.run([thread("t1", { subject: "x".repeat(80) })], archive);
  assert.match(app.actions.getState().error, /^Unable to archive “x{39}…”\./);
});
