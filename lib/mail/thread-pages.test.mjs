import assert from "node:assert/strict";
import test from "node:test";
import {
  mergeThreadPages,
  rowsPushedOffPage,
  threadAfterMove,
  threadNeighbours,
  threadPageSignature,
} from "./thread-pages.ts";
import { applyRecentThreadChanges, saveThreadAction } from "./thread-state.ts";

const row = (day, patch = {}) => ({
  id: `d${day}`,
  folder: "inbox",
  unread: false,
  messageCount: 1,
  date: new Date(Date.UTC(2026, 11, day)).toISOString(),
  ...patch,
});
const page = (days, patch = {}) => ({
  threads: days.map((day) => row(day)),
  total: 10,
  unread: 0,
  hasMore: true,
  ...patch,
});
const ids = (threads) => threads.map((thread) => thread.id);

test("opens the next conversation, then the previous, then nothing", () => {
  const threads = [row(3), row(2), row(1)];
  assert.equal(threadAfterMove(threads, "d3").id, "d2");
  assert.equal(threadAfterMove(threads, "d2").id, "d1");
  assert.equal(threadAfterMove(threads, "d1").id, "d2");
  assert.equal(threadAfterMove([row(1)], "d1"), null);
  assert.equal(threadAfterMove(threads, "missing"), null);
  assert.equal(threadAfterMove([], "d1"), null);
});

test("skips conversations that already left the list", () => {
  const threads = [row(5), row(4), row(3), row(2), row(1)];
  const without = (...gone) => (thread) => !gone.includes(thread.id);
  assert.equal(threadAfterMove(threads, "d4", without("d3")).id, "d2");
  assert.equal(threadAfterMove(threads, "d3", without("d1", "d2", "d4")).id, "d5");
  assert.equal(threadAfterMove(threads, "d5", without("d1", "d2", "d3", "d4")), null);
  // The open conversation may have left the list itself.
  const { previous, next } = threadNeighbours(threads, "d3", without("d3", "d2"));
  assert.deepEqual([previous.id, next.id], ["d4", "d1"]);
});

test("joins pages in order without duplicates and prefers page one", () => {
  const merged = mergeThreadPages([
    [row(9), row(5, { unread: true })],
    [row(5), row(4)],
    [row(4), row(3)],
  ]);
  assert.deepEqual(ids(merged), ["d9", "d5", "d4", "d3"]);
  assert.equal(merged[1].unread, true);
});

test("keeps rows that new mail pushed off page one", () => {
  const before = page([9, 8, 7]);
  assert.deepEqual(ids(rowsPushedOffPage(before, page([10, 9, 8]), {})), ["d7"]);
});

test("does not keep rows that left the middle of page one", () => {
  const before = page([9, 8, 7]);
  assert.deepEqual(rowsPushedOffPage(before, page([9, 7, 6]), {}), []);
  assert.deepEqual(rowsPushedOffPage(before, page([10], { hasMore: false }), {}), []);
  assert.deepEqual(rowsPushedOffPage(before, page([10, 9, 8]), { sort: "from" }), []);
});

test("kept rows stay as old as the page they came from", async () => {
  const before = page([9, 8, 7]);
  const apply = (threads) => applyRecentThreadChanges("pages", "inbox", threads);
  apply(before.threads);
  await saveThreadAction(
    "pages",
    "inbox",
    before.threads[2],
    { type: "archive" },
    async () => ({ ok: true }),
  );
  assert.deepEqual(apply(rowsPushedOffPage(before, page([10, 9, 8]), {})), []);
});

test("detects when later rows need to be fetched again", () => {
  const first = page([9, 8]);
  assert.equal(threadPageSignature(first), threadPageSignature(page([9, 8])));
  assert.notEqual(threadPageSignature(first), threadPageSignature(page([9, 8], { total: 9 })));
  assert.notEqual(threadPageSignature(first), threadPageSignature(page([9, 8], { unread: 1 })));
  assert.notEqual(threadPageSignature(first), threadPageSignature(page([10, 9])));
});
