import assert from "node:assert/strict";
import test from "node:test";
import { createDraftSaver } from "./draft-saver.ts";

const input = (text) => ({ to: "a@x.com", subject: "", text });

function harness(options = {}) {
  const store = new Map();
  const calls = [];
  const statuses = [];
  let next = 0;
  let gate = Promise.resolve();
  const saver = createDraftSaver({
    save: async (value) => {
      calls.push(value);
      await gate;
      if (options.fail?.()) throw new Error("offline");
      const id = value.draftId ?? `draft-${(next += 1)}`;
      store.set(id, value.text);
      return id;
    },
    remove: async (id) => {
      store.delete(id);
    },
    onStatus: (status) => statuses.push(status),
    ...options.saver,
  });
  return {
    saver,
    store,
    calls,
    statuses,
    hold() {
      let release;
      gate = new Promise((resolve) => (release = resolve));
      return release;
    },
  };
}

test("overlapping saves use one draft and keep the newest text", async () => {
  const { saver, store, calls, hold } = harness();
  const release = hold();
  const first = saver.save(input("a"), []);
  void saver.save(input("ab"), []);
  const last = saver.save(input("abc"), []);
  release();
  await Promise.all([first, last]);
  assert.deepEqual([...store], [["draft-1", "abc"]]);
  assert.equal(calls.length, 2);
});

test("sending waits for the first save, so its draft can be replaced", async () => {
  const { saver, calls, hold } = harness();
  const release = hold();
  void saver.save(input("a"), []);
  const finished = saver.finish();
  release();
  assert.equal(await finished, "draft-1");
  await saver.save(input("late"), []);
  assert.equal(calls.length, 1);
});

test("discarding during a save leaves nothing in Drafts", async () => {
  const { saver, store, hold } = harness();
  const release = hold();
  void saver.save(input("a"), []);
  const discarded = saver.discard();
  release();
  await discarded;
  assert.equal(store.size, 0);
});

test("a failed save is reported and can be retried", async () => {
  let offline = true;
  const { saver, store, statuses } = harness({ fail: () => offline });
  await assert.rejects(saver.save(input("a"), []), /offline/);
  assert.equal(statuses.at(-1), "error");
  offline = false;
  await saver.save(input("a"), []);
  assert.equal(store.get("draft-1"), "a");
  assert.equal(statuses.at(-1), "saved");
});

test("unchanged content is not saved twice", async () => {
  const { saver, calls } = harness();
  await saver.save(input("a"), []);
  await saver.save(input("a"), []);
  assert.equal(calls.length, 1);
});
