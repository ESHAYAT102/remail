import assert from "node:assert/strict";
import test from "node:test";
import { createPendingSendController, pendingBelongsToThread } from "./use-pending-send.ts";
import { editDraftFields } from "./draft-saver.ts";

const accepted = async () => ({
  ok: true,
  status: 200,
  json: async () => ({ id: "m", threadId: "t", sentAt: "now" }),
});
const input = { to: "a@x.com", subject: "Hi", text: "Hello" };
const file = new File(["data"], "a.txt");
const settle = () => new Promise((resolve) => setTimeout(resolve));

function harness({ respond = accepted, saveDraft = async () => "draft-1" } = {}) {
  const posts = [];
  const removed = [];
  const delivered = [];
  let ids = 0;
  const controller = createPendingSendController(
    {
      endpoint: "/api/mail/send?account=hosted",
      buildBody: (value, files) => {
        const form = new FormData();
        form.set("sendId", value.sendId);
        if (value.draftId) form.set("draftId", value.draftId);
        return files.length ? Promise.resolve(form) : form;
      },
      onDelivered: (item) => void delivered.push(item.id),
      saveDraft,
      removeDraft: async (id) => void removed.push(id),
    },
    {
      createId: () => `send-${(ids += 1)}`,
      schedule: () => 1,
      cancel() {},
      reportError() {},
      fetch: async (_url, init) => {
        posts.push(Object.fromEntries(init.body));
        return respond();
      },
    },
  );
  return { controller, posts, removed, delivered };
}

test("a queued message is kept in Drafts and its send replaces that draft", async () => {
  const { controller, posts } = harness();
  const { id } = controller.queue(input, [file]);
  await controller.deliver(id);
  assert.deepEqual(posts, [{ sendId: "send-1", draftId: "draft-1" }]);
});

test("closing the page never drops a message the beacon cannot carry", async () => {
  const { controller } = harness();
  controller.queue(input, [file]);
  controller.queue(input);
  await settle();
  assert.equal(controller.hasUnsent(), true);
  let beacons = 0;
  controller.flush(() => {
    beacons += 1;
    return false;
  });
  assert.equal(beacons, 1, "attachments never go through a beacon");
  assert.equal(controller.getPending().length, 2);
  assert.ok(controller.getPending().every((item) => item.draftSaved && item.status === "queued"));
});

test("a beacon reuses the send id and draft", async () => {
  const { controller } = harness();
  controller.queue(input);
  await settle();
  controller.flush((_url, body) => {
    assert.equal(body.get("sendId"), "send-1");
    assert.equal(body.get("draftId"), "draft-1");
    return true;
  });
  assert.equal(controller.hasUnsent(), false);
});

test("leaving the mail screen sends what is waiting", async () => {
  const { controller, posts, delivered } = harness();
  controller.queue(input, [file]);
  controller.detach();
  await settle();
  assert.equal(posts.length, 1);
  assert.deepEqual(delivered, [], "a screen that is gone must not navigate");
});

test("undo hands back the attachments and the draft", async () => {
  const { controller } = harness();
  const { id } = controller.queue({ ...input, attachments: [] }, [file]);
  await settle();
  const undone = controller.undo(id);
  assert.deepEqual(undone.input.files, [file]);
  assert.equal(undone.input.draftId, "draft-1");
  assert.equal(undone.input.sendId, undefined);
});

test("undo during the draft save removes the copy nobody tracks", async () => {
  const { controller, removed } = harness();
  controller.undo(controller.queue(input).id);
  await settle();
  assert.deepEqual(removed, ["draft-1"]);
});

test("an unchanged recalled send keeps its ID, while intentional edits drop it", async () => {
  const { controller } = harness({
    respond: async () => {
      throw new TypeError("network");
    },
  });
  const { id } = controller.queue(input);
  await controller.deliver(id);
  const undone = controller.undo(id);
  assert.equal(undone.input.sendId, id);
  assert.equal(controller.queue(undone.input).id, id);
  assert.equal(editDraftFields(undone.input, { text: input.text }).sendId, id);
  assert.equal(editDraftFields(undone.input, { text: "Edited" }).sendId, undefined);
});

test("the retry key is saved before sending, and a failed draft save blocks delivery", async () => {
  const saved = [];
  const { controller, posts } = harness({
    saveDraft: async (message) => {
      saved.push(message.sendId);
      if (saved.length === 1) throw new Error("Failed");
      return "draft-1";
    },
  });
  const { id } = controller.queue(input);
  assert.equal(await controller.deliver(id), false);
  assert.equal(posts.length, 0);
  assert.equal(await controller.deliver(id), true);
  assert.deepEqual(saved, [id, id]);
});

test("reopening a failed draft in the same tab requeues its original ID", async () => {
  let attempts = 0;
  const { controller, posts } = harness({
    respond: () => ++attempts === 1
      ? { ok: false, status: 503, json: async () => ({}) }
      : accepted(),
  });
  const { id } = controller.queue(input);
  assert.equal(await controller.deliver(id), false);
  assert.equal(controller.queue({ ...input, draftId: "draft-1", sendId: id }).status, "queued");
  assert.equal(await controller.deliver(id), true);
  assert.deepEqual(posts.map((post) => post.sendId), [id, id]);
});

test("a rejected send gets a new id once it is corrected", async () => {
  const { controller } = harness({
    respond: async () => ({ ok: false, status: 400, json: async () => ({ error: "Bad" }) }),
  });
  const { id } = controller.queue(input);
  await controller.deliver(id);
  assert.equal(controller.undo(id).input.sendId, undefined);
});

test("a failed message only blocks closing when Drafts has no copy", async () => {
  const respond = async () => ({ ok: false, status: 400, json: async () => ({}) });
  const kept = harness({ respond });
  await kept.controller.deliver(kept.controller.queue(input).id);
  assert.equal(kept.controller.hasUnsent(), false);
  const lost = harness({
    respond,
    saveDraft: async () => {
      throw new Error("offline");
    },
  });
  await lost.controller.deliver(lost.controller.queue(input).id);
  assert.equal(lost.controller.hasUnsent(), true);
});

test("a queued forward shows in the conversation it came from", () => {
  const item = { id: "1", input: { ...input, forwardOf: "m1" }, files: [], queuedAt: 0, sendAt: 0, status: "queued" };
  assert.equal(pendingBelongsToThread(item, "t", new Set(["m1"])), true);
  assert.equal(pendingBelongsToThread(item, "t", new Set(["m2"])), false);
});

test("a lost connection is explained in plain words", async () => {
  const { controller } = harness({
    respond: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  await controller.deliver(controller.queue(input).id);
  assert.equal(
    controller.getPending()[0].error,
    "Unable to send. Check your connection and try again.",
  );
});
