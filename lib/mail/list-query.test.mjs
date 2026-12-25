import assert from "node:assert/strict";
import test from "node:test";
import { pageThreads } from "./list-query.ts";

const thread = (id, date) => ({
  id, date, folder: "inbox", subject: id, snippet: "", unread: false, messageCount: 1,
  from: { name: "Bob", email: "bob@x.test" },
});

test("date filters include the first day and exclude the last", () => {
  const threads = [
    thread("a", "2026-01-31T23:59:59.999Z"),
    thread("b", "2026-02-01T00:00:00.000Z"),
    thread("c", "2026-03-01T00:00:00.000Z"),
  ];
  const ids = (q) => pageThreads(threads, { q, order: "asc" }).threads.map((item) => item.id);
  assert.deepEqual(ids("after:2026-02-01 before:2026-03-01"), ["b"]);
  assert.deepEqual(ids("in:anywhere before:2026-02-01"), ["a"]);
  assert.deepEqual(ids("after:2026-02-01"), ["b", "c"]);
});
