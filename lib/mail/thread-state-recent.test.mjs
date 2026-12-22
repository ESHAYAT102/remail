import assert from "node:assert/strict";
import test from "node:test";
import {
  applyRecentThreadChanges,
  persistThreadArchive,
  persistThreadUnread,
} from "./thread-state.ts";

const ok = async () => ({ ok: true });
const thread = (patch = {}) => ({
  id: "t1",
  unread: true,
  date: "2026-12-22T10:00:00.000Z",
  messageCount: 1,
  ...patch,
});

test("a stale list cannot undo a read or archive", async () => {
  applyRecentThreadChanges("a", "inbox", [thread()]);
  await persistThreadUnread("a", "t1", false, ok);
  assert.equal(applyRecentThreadChanges("a", "inbox", [thread()])[0].unread, false);
  await persistThreadArchive("a", "t1", "inbox", ok);
  assert.deepEqual(applyRecentThreadChanges("a", "inbox", [thread()]), []);
});

test("a reply after the change shows as unread in the inbox", async () => {
  applyRecentThreadChanges("b", "inbox", [thread({ id: "t2" })]);
  await persistThreadArchive("b", "t2", "inbox", ok);
  const reply = thread({ id: "t2", date: "2026-12-22T11:00:00.000Z", messageCount: 2 });
  assert.deepEqual(applyRecentThreadChanges("b", "inbox", [reply]), [reply]);
});
