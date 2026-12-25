import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { closeDatabase, createMailFixture } from "./testing.mjs";

const secretOf = (id) => `whsec_${Buffer.from(`secret-${id}`).toString("base64")}`;
let mail;
let alice;
let restoreConsole;

beforeEach(async () => {
  const error = console.error;
  mail = await createMailFixture();
  mail.logs = [];
  console.error = (...args) => mail.logs.push(args);
  restoreConsole = () => { console.error = error; };
  alice = await mail.addUser("alice", ["a.test", "b.test"]);
});
afterEach(() => {
  restoreConsole();
  mail.close();
});
after(closeDatabase);

const compose = (patch = {}) => ({ to: "bob@x.test", subject: "Update", text: "Hi", ...patch });

test("a shared webhook retries partial delivery after an owner's credentials recover", async () => {
  const secret = secretOf("alice");
  await mail.addUser("carol", ["c.test"], secret);
  await mail.rows("update resend_credentials set api_key = 'enc:v1:broken' where user_id = 'carol'");
  const event = mail.receive("shared", { to: ["me@a.test", "me@c.test"] });
  assert.equal((await mail.webhook(event, secret)).status, 503);
  assert.deepEqual((await mail.messages()).map((row) => row.user_id), ["alice"]);
  await mail.rows("update resend_credentials set api_key = 're_carol' where user_id = 'carol'");
  assert.equal((await mail.webhook(event, secret)).status, 200);
  assert.deepEqual((await mail.messages()).map((row) => row.user_id).sort(), ["alice", "carol"]);
});

test("inbound Bcc is omitted even from legacy rows and direction determines ownership", async () => {
  const id = await mail.ingest(mail.receive("blind", {
    from: "alice <me@a.test>", bcc: ["private@c.test"],
  }));
  assert.doesNotMatch(JSON.stringify(await mail.messages()), /private@c\.test/);
  await mail.rows(`update hosted_messages set bcc = '[{"email":"legacy@c.test"}]' where id = $1`, [id]);
  const [incoming] = (await alice.getThread(id)).messages;
  assert.equal(incoming.bcc, undefined);
  assert.equal(incoming.sentByUser, false);
  const sent = await alice.send(compose({ bcc: "allowed@c.test" }));
  const [outgoing] = (await alice.getThread(sent.threadId)).messages;
  assert.equal(outgoing.bcc[0].email, "allowed@c.test");
  assert.equal(outgoing.sentByUser, true);
});

test("an accepted send followed by a 5xx retains the draft retry key", async () => {
  const input = compose({ from: "me@a.test", sendId: "stable-retry", html: '<div class="redakt-composer"><p>Hi</p></div>' });
  const saved = await mail.composeRequest("draft", input);
  assert.equal(saved.status, 200);
  const { id } = await saved.json();
  mail.afterAccepted = () => Response.json({ name: "application_error", message: "PRIVATE" }, { status: 500 });
  const first = await mail.composeRequest("send", { ...input, draftId: id });
  assert.equal(first.status, 503);
  assert.doesNotMatch(JSON.stringify([await first.json(), mail.logs]), /PRIVATE/);
  const [reopened] = (await alice.getThread(id)).messages;
  assert.equal(reopened.draftContext.sendId, input.sendId);
  const retry = await mail.composeRequest("send", {
    ...input, ...reopened.draftContext, from: reopened.from.email,
    text: reopened.text, html: reopened.html, draftId: id,
  });
  assert.equal(retry.status, 200);
  assert.equal(mail.deliveries, 1);
  assert.equal(await alice.getThread(id), null);
});

test("the HTTP response makes a 5xx uncertain even without an error status in the body", async () => {
  mail.afterAccepted = () => Response.json({ name: "validation_error", message: "PRIVATE" }, { status: 502 });
  const input = compose({ from: "me@a.test", sendId: "stable-http-status" });
  assert.equal((await mail.composeRequest("send", input)).status, 503);
  assert.equal((await mail.composeRequest("send", input)).status, 200);
  assert.equal(mail.deliveries, 1);
});

test("recording a retried reply leaves a newer inbound reply unread in Inbox", async () => {
  const inReplyTo = await mail.ingest(mail.receive("p1", { created_at: "2026-01-01T10:00:00Z" }));
  const input = compose({ inReplyTo, threadId: inReplyTo, sendId: "record-reply" });
  const restore = dropTransactions(100);
  await assert.rejects(alice.send(input), /was sent/);
  restore();
  await mail.ingest(mail.receive("r1", {
    created_at: "2026-01-01T11:00:00Z", headers: { "In-Reply-To": "<p1@sender.test>" },
  }));
  await alice.send(input);
  assert.equal(mail.deliveries, 1);
  assert.equal((await alice.getFolderCounts()).inbox, 1);
  assert.equal((await alice.getThread(inReplyTo)).unread, true);
  assert.equal((await alice.getThread(inReplyTo)).folder, "inbox");
});

test("legacy drafts open separately, preserve quotes, can clear HTML, and cannot be updated after deletion", async () => {
  const threadId = await mail.ingest(mail.receive("p1"));
  const first = await alice.saveDraft(compose({ text: "Intro\n> Deliberate quote", html: "<p>Intro</p><blockquote>Deliberate quote</blockquote>" }));
  const second = await alice.saveDraft(compose());
  await mail.rows("update hosted_messages set thread_id = $1 where id in ($2, $3)", [threadId, first.id, second.id]);
  assert.deepEqual((await alice.listThreads("drafts")).threads.map((thread) => thread.id).sort(), [first.id, second.id].sort());
  const [message] = (await alice.getThread(first.id)).messages;
  assert.match(message.text, /> Deliberate quote/);
  assert.match(message.html, /<blockquote>Deliberate quote/);
  await alice.saveDraft({ ...compose(), id: first.id });
  assert.equal((await alice.getThread(first.id)).messages[0].html, undefined);
  await alice.deleteDraft(first.id);
  await assert.rejects(alice.saveDraft({ ...compose(), id: first.id }), /Draft not found/);
});

test("a 4 MB draft attachment is assembled from 1 MB chunks", async () => {
  const chunkSize = 1024 * 1024;
  const upload = crypto.randomUUID();
  for (let chunk = 0; chunk < 4; chunk++) {
    const result = await mail.composeRequest("upload", new Uint8Array(chunkSize).fill(chunk), "alice", {
      params: { upload, chunk: String(chunk) },
      headers: {
        "x-file-name": "four.bin", "x-file-type": "application/octet-stream",
        "x-file-size": String(4 * chunkSize),
      },
    });
    assert.equal(result.status, 204);
  }
  const body = new FormData();
  body.set("from", "me@a.test");
  body.set("attachmentUploadIds", upload);
  const saved = await mail.composeRequest("draft", body);
  assert.equal(saved.status, 200);
  const [file] = (await alice.getThread((await saved.json()).id)).messages[0].attachments;
  const bytes = Buffer.from(file.content, "base64");
  assert.equal(bytes.length, 4 * chunkSize);
  assert.equal(bytes.at(-1), 3);
});

test("a forward uses exact CIDs and falls back to HTML when plain text is empty", async () => {
  const forwardOf = await mail.ingest(mail.receive("cid", {
    text: "", html: '<p>Only HTML</p><img src="cid:abc10">',
    files: [
      { id: "a", filename: "attachment.png", content_id: "abc1" },
      { id: "b", filename: "shown.png", content_id: "abc10" },
    ],
  }));
  await alice.send(compose({ forwardOf }));
  const sent = mail.sent.get("sent-1");
  assert.equal(sent.attachments.find((file) => file.filename === "attachment.png").content_id, undefined);
  assert.equal(sent.attachments.find((file) => file.filename === "shown.png").content_id, "abc10");
  assert.match(sent.text, /Only HTML/);
});

/** Fails the next `count` transactions the way a dropped connection does. */
function dropTransactions(count, { afterCommit = false } = {}) {
  const run = mail.db.transaction.bind(mail.db);
  let left = count;
  mail.db.transaction = async (...args) => {
    if (left-- <= 0) return run(...args);
    if (afterCommit) await run(...args);
    throw new Error("Connection terminated unexpectedly");
  };
  return () => { mail.db.transaction = run; };
}

test("one email to two domains of the same account is stored once", async () => {
  const data = mail.receive("e1", { to: ["me@a.test", "me@b.test"] });
  for (let delivery = 0; delivery < 2; delivery += 1) {
    assert.equal((await mail.webhook(data, secretOf("alice"))).status, 200);
  }
  assert.equal((await mail.messages()).length, 1);
});

test("one email to two accounts reaches each through its own webhook", async () => {
  await mail.addUser("carol", ["c.test"]);
  const to = ["me@a.test", "me@c.test"];
  assert.equal((await mail.webhook(mail.receive("for-alice", { to }), secretOf("alice"))).status, 200);
  assert.equal((await mail.webhook(mail.receive("for-carol", { to }), secretOf("carol"))).status, 200);
  assert.deepEqual((await mail.messages()).map((row) => row.user_id).sort(), ["alice", "carol"]);
});

test("accounts sharing one Resend team each keep their own copy", async () => {
  await mail.addUser("carol", ["c.test"]);
  await mail.addUser("dave", ["d.test"], secretOf("alice"));
  const data = mail.receive("shared", { to: ["me@a.test", "me@c.test", "me@d.test"] });
  for (const id of ["alice", "carol", "alice", "carol"]) {
    assert.equal((await mail.webhook(data, secretOf(id))).status, 200);
  }
  assert.deepEqual((await mail.messages()).map((row) => row.user_id).sort(), ["alice", "carol", "dave"]);
});

test("mail that only copies a hosted address is delivered", async () => {
  for (const [id, field] of [["cc", "cc"], ["bcc", "bcc"], ["fwd", "received_for"]]) {
    const data = mail.receive(id, { to: ["list@x.test"], [field]: ["me@a.test"] });
    assert.equal((await mail.webhook(data, secretOf("alice"))).status, 200, field);
  }
  assert.equal((await mail.messages()).length, 3);
});

test("a signature from another account cannot create mail", async () => {
  await mail.addUser("carol", ["c.test"]);
  assert.equal((await mail.webhook(mail.receive("e1"), secretOf("carol"))).status, 400);
  await assert.rejects(mail.ingest(mail.receive("e2"), "carol"));
  assert.equal((await mail.messages()).length, 0);
});

/** Runs `action` and returns everything it logs, at any level. */
async function logged(action) {
  const levels = ["log", "info", "warn", "error"];
  const original = levels.map((level) => console[level]);
  const lines = [];
  for (const level of levels) console[level] = (...args) => lines.push(args);
  try {
    await action();
  } finally {
    levels.forEach((level, index) => { console[level] = original[index]; });
  }
  return lines;
}

const unconnected = (id) => mail.receive(id, {
  to: ["PRIVATE@elsewhere.test"], from: "PRIVATE@x.test", subject: "PRIVATE", text: "PRIVATE",
});

test("verified mail for an unconnected domain is acknowledged and not stored", async () => {
  await mail.addUser("carol", ["c.test"]);
  const data = unconnected("e1");
  for (const id of ["alice", "carol"]) {
    const lines = await logged(async () => {
      assert.equal((await mail.webhook(data, secretOf(id))).status, 200);
    });
    assert.deepEqual(lines, [["resend/webhook skipped mail for an unconnected domain"]]);
  }
  assert.equal((await mail.messages()).length, 0);
  assert.equal(mail.requests.length, 0, "the message is never fetched");
});

test("mail for an unconnected domain that nobody signed is refused", async () => {
  const data = unconnected("e1");
  assert.equal((await mail.webhook(data, secretOf("stranger"))).status, 400);
  await mail.rows("delete from resend_credentials");
  assert.equal((await mail.webhook(data, secretOf("alice"))).status, 400);
  assert.doesNotMatch(JSON.stringify(mail.logs), /PRIVATE|elsewhere/);
  assert.equal((await mail.messages()).length, 0);
});

test("mail for a connected domain keeps failing until its owner's credentials work", async () => {
  await mail.addUser("carol", ["c.test"]);
  // One hosted recipient is enough, whichever field names it.
  const events = [
    mail.receive("only"),
    mail.receive("mixed", { to: ["x@elsewhere.test"], cc: ["Me <me@A.test> "] }),
  ];
  const statuses = async (id) => {
    const results = [];
    for (const data of events) results.push((await mail.webhook(data, secretOf(id))).status);
    return results;
  };
  assert.deepEqual(await statuses("carol"), [400, 400], "signed by another account");
  const [saved] = await mail.rows("select * from resend_credentials where user_id = 'alice'");
  await mail.rows("update resend_credentials set webhook_secret = 'enc:v1:broken' where user_id = 'alice'");
  assert.deepEqual(await statuses("carol"), [400, 400], "unreadable credentials");
  await mail.rows("delete from resend_credentials where user_id = 'alice'");
  assert.deepEqual(await statuses("carol"), [400, 400], "no credentials");
  assert.deepEqual(await statuses("alice"), [400, 400], "no credentials");
  assert.equal((await mail.messages()).length, 0);

  await mail.rows("insert into resend_credentials(user_id,api_key,webhook_secret) values('alice',$1,$2)", [saved.api_key, saved.webhook_secret]);
  assert.deepEqual(await statuses("alice"), [200, 200]);
  assert.equal((await mail.messages()).length, 2);
});

test("mail without a readable recipient is not skipped as unconnected", async () => {
  for (const to of [[], ["undisclosed recipients"]]) {
    assert.equal((await mail.webhook(mail.receive("e1", { to }), secretOf("alice"))).status, 400);
  }
});

test("a domain lookup failure is retried, not treated as unconnected", async () => {
  const select = mail.db.select;
  mail.db.select = () => { throw new Error("Connection terminated unexpectedly"); };
  assert.equal((await mail.webhook(mail.receive("e1"), secretOf("alice"))).status, 400);
  mail.db.select = select;
  assert.equal((await mail.webhook(mail.receive("e1"), secretOf("alice"))).status, 200);
});

test("mail skipped before its domain is connected arrives when replayed", async () => {
  const data = mail.receive("e1", { to: ["me@new.test"] });
  assert.equal((await mail.webhook(data, secretOf("alice"))).status, 200);
  assert.equal((await mail.messages()).length, 0);
  await mail.rows("insert into domains(id,user_id,name) values('domain-new','alice','new.test')");
  assert.equal((await mail.messages()).length, 0, "connecting does not fetch it");
  assert.equal((await mail.webhook(data, secretOf("alice"))).status, 200);
  assert.equal((await mail.messages()).length, 1);
});

test("a slow duplicate delivery leaves read and archived state alone", async () => {
  await mail.ingest(mail.receive("p1", { subject: "Topic" }));
  const [{ thread_id: threadId }] = await mail.messages();
  for (const files of [[], [{ id: "file" }]]) {
    const id = `reply-${files.length}`;
    const data = mail.receive(id, { subject: "Re: Topic", headers: { "In-Reply-To": "<p1@sender.test>" }, files });
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    let first = true;
    mail.intercept = async ({ url }) => {
      if (url.pathname !== `/emails/receiving/${id}` || !first) return;
      first = false;
      await held;
    };
    const slow = mail.ingest(data);
    const stored = await mail.ingest(data);
    await alice.setThreadUnread(threadId, false);
    await alice.archiveThread(threadId);
    release();
    assert.equal(await slow, stored);
    const rows = await mail.messages();
    assert.ok(rows.every((row) => row.folder === "archived" && !row.unread && row.thread_id === threadId));
  }
  assert.equal((await mail.rows("select 1 from hosted_attachments")).length, 1);
});

test("simultaneous duplicate deliveries store one message", async () => {
  const data = mail.receive("e1", { files: [{ id: "f1" }, { id: "f2" }] });
  const responses = await Promise.all(Array.from({ length: 5 }, () => mail.webhook(data, secretOf("alice"))));
  assert.ok(responses.every((response) => response.status === 200));
  assert.equal((await mail.messages()).length, 1);
  assert.equal((await mail.rows("select 1 from hosted_attachments")).length, 2);
});

test("a delayed mark-as-read cannot mark a newer inbound reply read", async () => {
  await mail.ingest(mail.receive("p1", {
    subject: "Topic",
    created_at: "2026-01-01T10:00:00Z",
  }));
  const [{ thread_id: threadId, received_at: seen }] = await mail.messages();
  await alice.archiveThread(threadId);
  await mail.ingest(mail.receive("r1", {
    subject: "Re: Topic",
    created_at: "2026-01-01T11:00:00Z",
    headers: { "In-Reply-To": "<p1@sender.test>" },
  }));
  assert.equal(await alice.setThreadUnread(threadId, false, new Date(seen)), true);
  const detail = await alice.getThread(threadId);
  assert.equal(detail.folder, "inbox");
  assert.equal(detail.unread, true);
  assert.equal((await alice.getFolderCounts()).inbox, 1);
  assert.equal((await alice.getFolderCounts()).archived, 0);
});

test("every attachment page is fetched with valid parameters", async () => {
  for (const count of [100, 101, 205]) {
    const id = `many-${count}`;
    const files = Array.from({ length: count }, (_, index) => ({ id: `${count}-${index}` }));
    const stored = await mail.ingest(mail.receive(id, { files }));
    const rows = await mail.rows("select filename from hosted_attachments where message_id = $1", [stored]);
    assert.equal(new Set(rows.map((row) => row.filename)).size, count);
    const pages = mail.requests.filter(({ url }) => url.pathname === `/emails/receiving/${id}/attachments`);
    assert.equal(pages.length, Math.ceil(count / 100));
    assert.equal(pages[0].url.search, "?limit=100");
    if (pages[1]) assert.equal(pages[1].url.search, `?limit=100&after=${count}-99`);
  }
});

test("NUL and unpaired surrogates anywhere in a message do not block it", async () => {
  const bad = "\u0000\ud800";
  const stored = await mail.ingest(mail.receive("e1", {
    message_id: `<id${bad}@x>`, from: `b${bad}ob@x.test`, subject: `S${bad}`, text: `T${bad}`, html: `H${bad}`,
    to: [`"Me${bad}" <me@a.test>`], cc: [`c${bad}@x.test`], bcc: [`b${bad}@x.test`], reply_to: [`r${bad}@x.test`],
    headers: { from: `Bob${bad} <bob@x.test>`, [`x-${bad}`]: bad, references: `<r${bad}@x>` },
    files: [{ id: "f1", filename: `n${bad}`, content_type: `text/plain${bad}`, content_id: `c${bad}` }],
  }));
  const [row] = await mail.messages();
  assert.equal(row.id, stored);
  assert.ok(!JSON.stringify(row).includes("\\u0000"));
  assert.equal(row.from.email, "bob@x.test");
});

test("incomplete provider metadata does not block a message", async () => {
  await mail.ingest(mail.receive("e1", {
    created_at: "not a date", files: [{ id: "f1", content_type: null, size: null, filename: null }],
  }));
  const [file] = await mail.rows("select * from hosted_attachments");
  assert.equal(file.mime_type, "application/octet-stream");
  assert.equal(file.size, "bytes of f1".length);
});

test("sender names with quotes and commas keep a usable address", async () => {
  for (const [index, [from, name]] of [
    ['"Doe, \\"JD\\" Jane" <jane@x.test>', 'Doe, "JD" Jane'],
    ["Jane Doe <jane@x.test>", "Jane Doe"],
    ["<jane@x.test>", ""],
    ["jane@x.test", ""],
  ].entries()) {
    const id = await mail.ingest(mail.receive(`e${index}`, { headers: { from } }));
    const [row] = await mail.rows(`select "from" from hosted_messages where id = $1`, [id]);
    assert.deepEqual(row.from, { name, email: "jane@x.test" });
  }
});

test("a reply never joins or converts a draft with the same subject", async () => {
  const sent = await alice.send(compose());
  const draft = await alice.saveDraft(compose({ text: "unsent" }));
  await mail.ingest(mail.receive("r1", { subject: "Re: Update" }));
  const rows = await mail.messages();
  assert.equal(rows.find((row) => row.id === draft.id).folder, "drafts");
  assert.equal(rows.find((row) => row.direction === "inbound").thread_id, sent.threadId);
  const updated = await alice.saveDraft({ ...compose({ text: "more" }), id: draft.id });
  assert.equal(updated.id, draft.id);
  assert.equal((await alice.getThread(draft.id)).messages[0].date, updated.version);
  await alice.send(compose({ draftId: draft.id }));
  assert.equal((await mail.rows("select 1 from hosted_messages where id = $1", [draft.id])).length, 0);
});

test("thread actions leave a draft in the same conversation untouched", async () => {
  await mail.ingest(mail.receive("p1", { subject: "Topic" }));
  const [{ id: inReplyTo, thread_id: threadId }] = await mail.messages();
  const draft = await alice.saveDraft(compose({ subject: "Re: Topic" }));
  await mail.rows("update hosted_messages set thread_id = $1 where id = $2", [threadId, draft.id]);
  const collection = await alice.createCollection("Work");
  const state = async () => (await mail.rows("select folder, unread from hosted_messages where id = $1", [draft.id]))[0];
  await alice.archiveThread(threadId);
  await alice.moveThread(threadId, "trash");
  await alice.setThreadCollection(threadId, collection.id, true);
  await alice.setThreadUnread(threadId, true);
  await mail.ingest(mail.receive("r2", { subject: "Re: Topic", headers: { references: "<p1@sender.test>" } }));
  assert.deepEqual(await state(), { folder: "drafts", unread: false });
  await alice.send(compose({ subject: "Re: Topic", threadId, inReplyTo }));
  assert.deepEqual(await state(), { folder: "drafts", unread: false });
  await alice.send(compose({ subject: "Re: Topic", threadId, inReplyTo, draftId: draft.id }));
  assert.equal(await state(), undefined);
});

test("a brief database failure after sending is retried on the server", async () => {
  for (const afterCommit of [false, true]) {
    const restore = dropTransactions(1, { afterCommit });
    const result = await alice.send(compose({ sendId: crypto.randomUUID(), attachments: [
      { filename: "a.txt", mimeType: "text/plain", size: 1, data: "YQ==" },
    ] }));
    restore();
    const files = await mail.rows("select 1 from hosted_attachments where message_id = $1", [result.id]);
    assert.equal(files.length, 1);
  }
  assert.equal(mail.deliveries, 2);
  assert.equal((await mail.messages()).length, 2);
});

test("a long database failure says the message was sent, and retrying records it once", async () => {
  const input = compose({ sendId: crypto.randomUUID() });
  const restore = dropTransactions(100);
  await assert.rejects(alice.send(input), /was sent/);
  restore();
  const first = await alice.send(input);
  assert.deepEqual(await alice.send(input), first);
  assert.deepEqual(await alice.findSentByRequest(input.sendId), first);
  assert.equal(await alice.findSentByRequest("different-request"), null);
  assert.equal(mail.deliveries, 1);
  assert.equal((await mail.messages()).length, 1);
});

test("undoing and editing a failed send delivers the edited message", async () => {
  const restore = dropTransactions(100);
  await assert.rejects(alice.send(compose({ sendId: crypto.randomUUID() })));
  restore();
  // Recalling a send queues it again under a new id.
  await alice.send(compose({ sendId: crypto.randomUUID(), text: "Edited" }));
  assert.equal(mail.deliveries, 2);
  assert.deepEqual((await mail.messages()).map((row) => row.text), ["Edited"]);
});

test("a retry whose reply headers changed is still delivered once", async () => {
  const parent = await alice.send(compose());
  const input = compose({ sendId: crypto.randomUUID(), inReplyTo: parent.id, threadId: parent.threadId });
  const restore = dropTransactions(100);
  await assert.rejects(alice.send(input));
  restore();
  await mail.rows("update hosted_messages set message_id = '<learned@resend.test>' where id = $1", [parent.id]);
  await alice.send(input);
  assert.equal(mail.deliveries, 2);
  assert.equal((await mail.messages()).length, 2);
});

test("reusing a send id for different content explains itself and sends nothing", async () => {
  const sendId = crypto.randomUUID();
  await alice.send(compose({ sendId }));
  await assert.rejects(alice.send(compose({ sendId, text: "Different" })), /earlier attempt/i);
  assert.equal(mail.deliveries, 1);
});

test("a retry waits for an attempt that is still in progress", async () => {
  let busy = 1;
  mail.intercept = ({ method }) => method === "POST" && busy-- > 0
    ? Response.json({ statusCode: 409, name: "concurrent_idempotent_requests", message: "in progress" }, { status: 409 })
    : undefined;
  await alice.send(compose({ sendId: crypto.randomUUID() }));
  assert.equal(mail.deliveries, 1);
});

test("send ids that cannot be a header are refused before sending", async () => {
  for (const sendId of ["é\u2028", "a\nb", "x".repeat(300)]) {
    await assert.rejects(alice.send(compose({ sendId })), /Invalid send/);
  }
  assert.equal(mail.deliveries, 0);
});

test("text the database cannot store is cleaned before sending", async () => {
  await alice.send(compose({ subject: "S\u0000", text: "T\u0000\ud800", to: "bob\ud800@x.test" }));
  await alice.saveDraft(compose({ text: "D\u0000", to: "b\ud800@x.test" }));
  assert.equal((await mail.messages()).length, 2);
});

test("replying to your own sent message continues its references", async () => {
  await mail.ingest(mail.receive("p1", { headers: { references: "<root@x>" } }));
  const [parent] = await mail.messages();
  const reply = await alice.send(compose({ inReplyTo: parent.id, threadId: parent.thread_id }));
  await mail.rows("update hosted_messages set message_id = '<mine@resend.test>' where id = $1", [reply.id]);
  await alice.send(compose({ inReplyTo: reply.id, threadId: parent.thread_id }));
  assert.equal(mail.sent.get("sent-2").headers.References, "<root@x> <p1@sender.test> <mine@resend.test>");
});

test("a reply joins the sent message it references, not the latest with that subject", async () => {
  const january = await alice.send(compose({ subject: "Invoice" }));
  await alice.send(compose({ subject: "Invoice" }));
  const id = await mail.ingest(mail.receive("r1", {
    subject: "Re: Invoice", headers: { "in-reply-to": "<sent-1@resend.test>" },
  }));
  const rows = await mail.messages();
  assert.equal(rows.find((row) => row.id === id).thread_id, january.threadId);
  assert.equal(rows.find((row) => row.id === january.id).message_id, "<sent-1@resend.test>");
});

test("an ambiguous reply starts its own conversation instead of guessing", async () => {
  await alice.send(compose({ subject: "Invoice" }));
  await alice.send(compose({ subject: "Invoice" }));
  mail.intercept = ({ url }) => url.pathname.startsWith("/emails/sent-")
    ? Response.json({ statusCode: 429, name: "rate_limit_exceeded", message: "slow down" }, { status: 429 })
    : undefined;
  for (const [id, headers] of [["r1", { "in-reply-to": "<sent-1@resend.test>" }], ["r2", {}]]) {
    const stored = await mail.ingest(mail.receive(id, { from: "bob@x.test", subject: "Re: Invoice", headers }));
    const [row] = await mail.rows("select thread_id from hosted_messages where id = $1", [stored]);
    assert.equal(row.thread_id, stored);
  }
});

test("a folder insert repeated after a lost response still succeeds", async () => {
  mail.repeatQueries(/^insert into "hosted_collections"/);
  const folder = await alice.createCollection("Work");
  mail.repeatQueries(null);
  assert.equal(folder.name, "Work");
  await assert.rejects(alice.createCollection("work"), /already exists/);
  assert.equal((await alice.listCollections()).length, 1);
});

test("failures are logged without message content", async () => {
  const data = mail.receive("e1", { text: "PRIVATE BODY" });
  mail.db.transaction = async (run) => {
    await run({ insert: () => { throw Object.assign(new Error("Failed query: x\nparams: PRIVATE BODY"), { query: "x", params: ["PRIVATE BODY"] }); } });
  };
  assert.equal((await mail.webhook(data, secretOf("alice"))).status, 400);
  assert.equal(mail.logs.length, 1);
  assert.doesNotMatch(JSON.stringify(mail.logs), /PRIVATE/);
});

test("a draft keeps its context in its own thread", async () => {
  await mail.ingest(mail.receive("p1", { subject: "Topic", headers: { "x-remail-draft": "spoofed" } }));
  const [{ id: inReplyTo, thread_id: threadId }] = await mail.messages();
  const { id } = await alice.saveDraft(compose({ inReplyTo, threadId }));
  const draft = await alice.getThread(id);
  assert.equal(draft.draftId, id);
  assert.deepEqual(draft.messages[0].draftContext, { inReplyTo, threadId, forwardOf: undefined });
  await alice.saveDraft({ ...compose({ forwardOf: inReplyTo }), id });
  assert.equal((await alice.getThread(id)).messages[0].draftContext.forwardOf, inReplyTo);

  // Even a draft stored in the conversation by an older version stays out of it.
  await mail.rows("update hosted_messages set thread_id = $1 where id = $2", [threadId, id]);
  const conversation = await alice.getThread(threadId);
  assert.equal(conversation.draftId, undefined);
  assert.deepEqual(conversation.messages.map((message) => message.id), [inReplyTo]);
  assert.equal(conversation.messages[0].draftContext, undefined);

  await alice.send(compose({ draftId: id, inReplyTo, threadId }));
  assert.doesNotMatch(JSON.stringify([...mail.sent.values()]), /x-remail-draft/);
});

const forwardable = (patch = {}) => mail.receive("orig", {
  subject: "Photos", headers: { from: '"Shop <b>" <shop@x.test>' }, text: "Original text",
  html: `<html><head><style>.a{color:red}</style></head><body onload="x()"><p class="a">Original</p><script>steal()</script><img src="cid:pic@x"><img src="cid:${"l".repeat(140)}"></body></html>`,
  files: [
    { id: "f1", filename: "pic.png", content_type: "image/png", content_disposition: "inline", content_id: "<pic@x>" },
    { id: "f2", filename: "long.png", content_type: "image/png", content_id: "l".repeat(140) },
    { id: "f3", filename: "invoice.pdf", content_type: "application/pdf", content_disposition: "inline", content_id: "unused@x" },
  ],
  ...patch,
});

test("a forward carries the original and leaves its conversation alone", async () => {
  const forwardOf = await mail.ingest(forwardable());
  const before = await mail.messages();
  const result = await alice.send(compose({
    subject: "Fwd: Photos", text: "See below", html: "<p>See below</p>", forwardOf,
    // Never honoured together with forwardOf, whatever a client sends.
    inReplyTo: forwardOf, threadId: before[0].thread_id,
    attachments: [{ filename: "mine.txt", mimeType: "text/plain", size: 1, data: "YQ==" }],
  }));
  const original = (await mail.messages()).find((row) => row.id === forwardOf);
  assert.deepEqual(original, before[0]);
  assert.notEqual(result.threadId, original.thread_id);

  const sent = mail.sent.get("sent-1");
  assert.equal(sent.headers, undefined);
  assert.match(sent.text, /^See below\n\n-+ Forwarded message -+\nFrom: .*<shop@x\.test>\nDate: .+\nSubject: Photos\nTo: me@a\.test\n\nOriginal text$/);
  assert.ok(sent.html.indexOf("See below") < sent.html.indexOf("Forwarded message"));
  assert.ok(sent.html.indexOf("Forwarded message") < sent.html.indexOf("Original"));
  assert.match(sent.html, /Shop &lt;b&gt;/);
  assert.doesNotMatch(sent.html, /script|onload|steal/);
  assert.match(sent.html, /cid:pic@x/);
  const files = Object.fromEntries(sent.attachments.map((file) => [file.filename, file]));
  assert.deepEqual(Object.keys(files).sort(), ["invoice.pdf", "long.png", "mine.txt", "pic.png"]);
  assert.equal(files["pic.png"].content_id, "pic@x");
  assert.ok(files["long.png"].content_id.length < 128);
  assert.ok(sent.html.includes(`cid:${files["long.png"].content_id}`));
  assert.equal(files["invoice.pdf"].content_id, undefined, "an unreferenced id would hide the file");
  assert.equal(Buffer.from(files["pic.png"].content).toString(), "bytes of f1");

  const [message] = (await alice.getThread(result.threadId)).messages;
  assert.match(message.html, /Original/, "the sent copy shows the forwarded content");
  assert.deepEqual(message.attachments.filter((file) => file.inline).map((file) => file.filename).sort(), ["long.png", "pic.png"]);
});

test("a retried forward is delivered once", async () => {
  const forwardOf = await mail.ingest(forwardable());
  const input = compose({ forwardOf, sendId: crypto.randomUUID() });
  const restore = dropTransactions(100);
  await assert.rejects(alice.send(input), /was sent/);
  restore();
  await alice.send(input);
  assert.equal(mail.deliveries, 1);
});

test("text-only and HTML-only messages can be forwarded", async () => {
  const text = await mail.ingest(mail.receive("t", { text: "a < b", html: null }));
  const html = await mail.ingest(mail.receive("h", { text: null, html: "<style>p{}</style><p>One &amp; two</p><p>Three</p>" }));
  await alice.send(compose({ forwardOf: text }));
  await alice.send(compose({ forwardOf: text, html: "<p>Hi</p>" }));
  await alice.send(compose({ forwardOf: html }));
  const [plain, mixed, rich] = [...mail.sent.values()];
  assert.equal(plain.html, undefined);
  assert.match(mixed.html, /a &lt; b/);
  assert.match(rich.text, /One & two\nThree$/);
});

test("only the owner's own messages can be forwarded", async () => {
  const carol = await mail.addUser("carol", ["c.test"]);
  const forwardOf = await mail.ingest(forwardable());
  await assert.rejects(carol.send(compose({ forwardOf })), /not found/);
  const draft = await alice.saveDraft(compose());
  await assert.rejects(alice.send(compose({ forwardOf: draft.id })), /not found/);
  assert.equal(mail.deliveries, 0);
});

test("a forward over 25 MB is refused before sending", async () => {
  const forwardOf = await mail.ingest(forwardable());
  const limit = 25 * 1024 * 1024;
  const encoded = (bytes) => Buffer.alloc(bytes).toString("base64");
  await mail.rows("delete from hosted_attachments where filename <> 'invoice.pdf'");
  await mail.rows("update hosted_attachments set content = $1", [encoded(limit)]);
  await alice.send(compose({ forwardOf }));
  await assert.rejects(alice.send(compose({ forwardOf, attachments: [
    { filename: "a", mimeType: "text/plain", size: 1, data: "YQ==" },
  ] })), /25 MB/);
  await mail.rows("update hosted_attachments set content = $1", [encoded(limit + 1)]);
  await assert.rejects(alice.send(compose({ forwardOf })), /25 MB/);
  assert.equal(mail.deliveries, 1);
});

test("a reply stays in spam but still revives archived mail", async () => {
  await mail.ingest(mail.receive("p1", { subject: "Topic" }));
  const [{ thread_id: threadId }] = await mail.messages();
  for (const [folder, expected] of [["spam", "spam"], ["trash", "inbox"], ["archived", "inbox"]]) {
    await mail.rows("update hosted_messages set folder = $1, unread = false", [folder]);
    await mail.ingest(mail.receive(`r-${folder}`, { subject: "Re: Topic", headers: { references: "<p1@sender.test>" } }));
    const rows = await mail.messages();
    assert.ok(rows.every((row) => row.thread_id === threadId && row.folder === expected && row.unread), folder);
  }
});

test("Sent keeps a conversation after it is answered or archived", async () => {
  const { threadId } = await alice.send(compose({ text: "Question" }));
  await mail.ingest(mail.receive("r1", { subject: "Re: Update", text: "Answer" }));
  const sent = async () => (await alice.listThreads("sent")).threads.map(({ id, folder, snippet, messageCount }) => ({ id, folder, snippet, messageCount }));
  assert.deepEqual(await sent(), [{ id: threadId, folder: "inbox", snippet: "Question", messageCount: 2 }]);
  await alice.archiveThread(threadId);
  assert.equal((await sent())[0].folder, "archived");
  assert.equal((await alice.listThreads("archived")).total, 1);
  assert.equal((await alice.listThreads("inbox")).total, 0);
  await alice.moveThread(threadId, "trash");
  assert.deepEqual(await sent(), []);
});
