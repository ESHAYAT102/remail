import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { closeDatabase, createMailFixture } from "./testing.mjs";

let mail;
let alice;
beforeEach(async () => {
  mail = await createMailFixture();
  alice = await mail.addUser("alice", ["a.test", "b.test"]);
});
afterEach(() => {
  process.env.DEMO_MODE = "false";
  mail.close();
});
after(closeDatabase);

const empty = { imported: 0, checked: 0, more: false };
async function sync(body, userId) {
  const response = await mail.sync(body, userId);
  assert.equal(response.status, 200);
  return response.json();
}

test("sync requires a session and a JSON object with a valid optional cursor", async () => {
  assert.equal((await mail.sync({}, null)).status, 401);
  for (const body of ["{", null, [], ...[null, 2, {}, "", "a/b", "a".repeat(129)].map((cursor) => ({ cursor }))]) {
    assert.equal((await mail.sync(body)).status, 400);
  }
  assert.equal(mail.requests.length, 0);
});

test("demo and users without domains never contact Resend", async () => {
  await mail.addUser("carol", []);
  mail.receive("mine");
  assert.deepEqual(await sync({}, "carol"), empty);
  process.env.DEMO_MODE = "true";
  assert.deepEqual(await sync(), empty);
  const settings = await mail.composeRequest("settings", { apiKey: "re_test", webhookSecret: "whsec_test" });
  assert.equal(settings.status, 403);
  assert.equal(mail.requests.length, 0);
});

test("sync filters team metadata before fetching bodies or attachments, using only the session owner", async () => {
  await mail.addUser("carol", ["c.test"]);
  mail.receive("private", { to: ["me@c.test"], files: [{ id: "private-file" }] });
  mail.receive("elsewhere", { to: ["me@a.test.other"] });
  mail.receive("forward", { to: ["me@a.test"], received_for: ["me@c.test"] });
  mail.receive("alias", { to: ["list@x.test"], received_for: ["Me <alias@B.TEST>"] });
  mail.receive("copy", { to: ["list@x.test"], cc: ["me@a.test"] });
  mail.receive("shared", { to: ["me@a.test", "me@b.test", "me@c.test"] });

  assert.deepEqual(await sync({ userId: "carol" }), { imported: 3, checked: 3, more: false });
  assert.deepEqual(mail.requests.map(({ url }) => url.pathname), [
    "/emails/receiving", "/emails/receiving/alias", "/emails/receiving/copy", "/emails/receiving/shared",
  ]);
  assert.ok(mail.requests.every(({ headers }) => headers.get("authorization") === "Bearer re_alice"));
  assert.ok((await mail.messages()).every((row) => row.user_id === "alice"));

  assert.deepEqual(await sync({}, "carol"), { imported: 3, checked: 3, more: false });
  assert.deepEqual(await sync({}, "carol"), { imported: 0, checked: 3, more: false });
  const rows = await mail.messages();
  assert.deepEqual(rows.filter((row) => row.message_id === "<shared@sender.test>").map((row) => row.user_id).sort(),
    ["alice", "carol"]);
});

test("one bounded page advances through unrelated mail, known items and partial pages without skipping mail", async () => {
  for (let i = 0; i < 10; i++) mail.receive(`item-${i}`);
  await mail.ingest(mail.receive("known"));
  for (let i = 0; i < 25; i++) mail.receive(`other-${i}`, { to: ["other@x.test"] });
  mail.requests.length = 0;
  let page = await sync();
  assert.equal(mail.requests.length, 1);
  assert.equal(mail.requests[0].url.search, "?limit=25");
  assert.equal(page.checked, 0);
  assert.equal(page.imported, 0);
  let imported = 0;
  let checked = 0;
  for (const count of [4, 4, 2]) {
    assert.ok(page.more && page.cursor);
    const { cursor } = page;
    mail.requests.length = 0;
    page = await sync({ cursor });
    assert.equal(mail.requests[0].url.searchParams.get("after"), cursor);
    assert.equal(mail.requests.length, count + 1);
    assert.equal(page.imported, count);
    imported += page.imported;
    checked += page.checked;
  }
  assert.equal(page.more, false);
  assert.ok(!("cursor" in page));
  assert.equal(imported, 10);
  assert.equal(checked, 11);
  assert.equal((await mail.messages()).length, 11);
});

test("a webhook and parallel sync requests only count the winning insert", async () => {
  const data = mail.receive("race", { files: [{ id: "f" }] });
  const [first, second] = await Promise.all([sync(), sync()]);
  assert.equal(first.imported + second.imported, 1);
  assert.equal((await mail.rows("select 1 from hosted_attachments")).length, 1);
  const [stored] = await mail.messages();
  assert.equal(await mail.ingest(data), stored.id);

  const next = mail.receive("racing-webhook");
  let webHookWon = false;
  mail.intercept = async ({ url }) => {
    if (url.pathname !== "/emails/receiving/racing-webhook" || webHookWon) return;
    webHookWon = true;
    const id = await mail.ingest(next);
    await alice.setThreadUnread(id, false);
    await alice.archiveThread(id);
  };
  assert.deepEqual(await sync(), { imported: 0, checked: 2, more: false });
  const rows = await mail.messages();
  assert.equal(rows.length, 2);
  const winner = rows.find((row) => row.provider_email_id === "racing-webhook");
  assert.equal(winner.folder, "archived");
  assert.equal(winner.unread, false);
});

test("a lost commit response counts the original insert exactly once", async () => {
  mail.receive("commit", { files: [{ id: "f" }] });
  const run = mail.db.transaction.bind(mail.db);
  let attempts = 0;
  mail.db.transaction = async (...args) => {
    const result = await run(...args);
    if (++attempts === 1) throw new Error("Connection terminated unexpectedly");
    return result;
  };
  assert.deepEqual(await sync(), { imported: 1, checked: 1, more: false });
  assert.equal(attempts, 2);
  assert.equal((await mail.rows("select 1 from hosted_attachments")).length, 1);
  assert.deepEqual(await sync(), { imported: 0, checked: 1, more: false });
});

test("retry after a failed fetch skips committed messages and discloses no provider details", async (t) => {
  mail.receive("one");
  mail.receive("two");
  mail.intercept = ({ url }) => url.pathname.endsWith("/two")
    ? Response.json({ name: "application_error", message: "PRIVATE" }, { status: 500 })
    : undefined;
  const log = t.mock.method(console, "error", () => {});
  const failed = await mail.sync();
  assert.equal(failed.status, 502);
  assert.doesNotMatch(await failed.text(), /PRIVATE/);
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map((call) => call.arguments)), /PRIVATE/);
  mail.intercept = null;
  assert.deepEqual(await sync(), { imported: 1, checked: 2, more: false });
  assert.equal(mail.requests.filter(({ url }) => url.pathname.endsWith("/one")).length, 1);
  assert.equal((await mail.messages()).length, 2);
});

test("recovering missing parents and older replies preserves the read archive; a newer reply revives it", async () => {
  const thread = await mail.ingest(mail.receive("latest", {
    headers: { References: "<ROOT@sender.test>" }, created_at: "2026-07-03",
  }));
  await alice.setThreadUnread(thread, false);
  await alice.archiveThread(thread);
  mail.receive("root", { created_at: "2026-07-01" });
  const reply = { headers: { "in-reply-to": "<root@sender.test>" }, subject: "Re: Hello" };
  mail.receive("older", { ...reply, created_at: "2026-07-02" });
  mail.receive("tie", { ...reply, created_at: "2026-07-03" });
  assert.deepEqual(await sync(), { imported: 3, checked: 4, more: false });
  const allIn = async (folder, unread) => {
    const rows = await mail.messages();
    assert.ok(rows.every((row) => row.thread_id === thread && row.folder === folder && row.unread === unread));
  };
  await allIn("archived", false);
  mail.receive("new", { ...reply, created_at: "2026-07-04" });
  assert.equal((await sync()).imported, 1);
  await allIn("inbox", true);
  await alice.setThreadUnread(thread, false);
  await alice.moveThread(thread, "spam");
  mail.receive("spam", { ...reply, created_at: "2026-07-05" });
  assert.equal((await sync()).imported, 1);
  await allIn("spam", false);
});
