import assert from "node:assert/strict";
import test from "node:test";
import { composeFromRequest, queuedAttachments } from "./compose.ts";
import { composeFields, saveQueuedDraft } from "./draft-client.ts";
import { createPendingSendController } from "./use-pending-send.ts";

const input = { to: "reader@example.invalid", text: "hello", subject: "file", threadId: "original" };
const version = "2026-12-25T13:00:00.000Z";
const file = new File(["example"], "hello.txt", { type: "text/plain" });

test("attachment draft is durable before queueing, with only a reference in the page-exit beacon", async (t) => {
  const urls = [];
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    urls.push(url);
    if (url.includes("/attachment-uploads")) {
      assert.equal(await body.text(), "example");
      return new Response(null, { status: 204 });
    }
    assert.equal(body.has("files"), false);
    assert.equal(body.has("threadId"), false);
    assert.ok(body.get("attachmentUploadIds"));
    return Response.json({ id: "saved", version });
  });
  const message = await saveQueuedDraft("hosted", input, [file], false);
  assert.equal(urls.length, 2);
  assert.match(urls[1], /drafts/);
  const queue = createPendingSendController({
    endpoint: "/api/mail/send", buildBody: composeFields, onDelivered() {},
  });
  queue.queue(message, [file]);
  const beacons = [];
  queue.flush((_, body) => Boolean(beacons.push(body)));
  queue.flush((_, body) => Boolean(beacons.push(body)));
  assert.equal(beacons.length, 1);
  assert.equal(beacons[0].has("files"), false);
  const { input: received } = await composeFromRequest(new Request("http://localhost", {
    method: "POST", body: beacons[0],
  }));
  assert.equal(received.threadId, "original");
  assert.equal(received.draftId, "saved");
  assert.equal(received.draftVersion, version);
  assert.equal(typeof received.sendId, "string");
  const draft = {
    folder: "drafts", draftId: "saved",
    messages: [{ id: "saved", date: version, attachments: [
      { filename: file.name, mimeType: file.type, size: file.size, content: "ZXhhbXBsZQ==" },
    ] }],
  };
  assert.equal(queuedAttachments(received, draft)[0].data, "ZXhhbXBsZQ==");
  assert.throws(() => queuedAttachments(received, null));
  assert.throws(() => queuedAttachments(received, { ...draft, folder: "sent" }));
  assert.throws(() => queuedAttachments({ ...received, draftVersion: "stale" }, draft));
});

test("a versioned queued send retains its draft version and retry ID", async () => {
  const attempts = [];
  const queue = createPendingSendController({
    endpoint: "/api/mail/send",
    buildBody: composeFields,
    onDelivered() {},
    saveDraft() { assert.fail("an autosave would replace the queued version"); },
  }, {
    schedule() {},
    async fetch(_url, { body }) {
      attempts.push([body.get("draftVersion"), body.get("sendId"), body.has("files")]);
      if (attempts.length === 1) throw new TypeError("Offline");
      return Response.json({ id: "sent", threadId: "original", sentAt: version });
    },
  });
  const item = queue.queue({ ...input, draftId: "saved", draftVersion: version }, [file]);
  assert.equal(await queue.deliver(item.id), false);
  assert.equal(await queue.deliver(item.id), true);
  assert.deepEqual(attempts, [[version, item.id, false], [version, item.id, false]]);
});

test("refused beacon leaves the draft and files available for Undo", () => {
  const queue = createPendingSendController({
    endpoint: "/api/mail/send", buildBody: composeFields, onDelivered() {},
  });
  const item = queue.queue({ ...input, draftId: "saved", draftVersion: version }, [file]);
  queue.flush(() => false);
  const undone = queue.undo(item.id);
  assert.equal(undone.files[0], file);
  assert.equal(undone.input.draftId, "saved");
  queue.flush(() => assert.fail("an undone message must never be sent"));
});

test("upload or draft failure cannot silently enqueue a message without its file", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "Offline" }, { status: 503 }));
  await assert.rejects(saveQueuedDraft("hosted", input, [file], false), /Offline/);
  await assert.rejects(saveQueuedDraft("hosted", input, [file], true), /Offline/);
});
