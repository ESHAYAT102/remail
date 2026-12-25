import assert from "node:assert/strict";
import test from "node:test";
import { createTitleBadge } from "./title-badge.ts";

function setup(initial) {
  const page = { title: initial, writes: 0 };
  const badge = createTitleBadge({
    read: () => page.title,
    write: (title) => {
      page.title = title;
      page.writes += 1;
    },
  });
  return { page, badge };
}

test("adds, updates and removes one prefix", () => {
  const { page, badge } = setup("Inbox · Remail");
  badge.setCount(2);
  assert.equal(page.title, "(2) Inbox · Remail");
  badge.setCount(3);
  assert.equal(page.title, "(3) Inbox · Remail");
  badge.setCount(0);
  assert.equal(page.title, "Inbox · Remail");
});

test("follows titles set by navigation and stops writing once applied", () => {
  const { page, badge } = setup("Inbox · Remail");
  badge.setCount(2);
  page.title = "Hello · Remail";
  badge.sync();
  assert.equal(page.title, "(2) Hello · Remail");
  const { writes } = page;
  badge.sync();
  badge.sync();
  assert.equal(page.writes, writes);
});

test("keeps a subject that already starts with a number in parentheses", () => {
  const { page, badge } = setup("(2) tickets · Remail");
  badge.setCount(2);
  assert.equal(page.title, "(2) (2) tickets · Remail");
  badge.sync();
  assert.equal(page.title, "(2) (2) tickets · Remail");
  badge.clear();
  assert.equal(page.title, "(2) tickets · Remail");
});

test("clears its own prefix but leaves a newer title alone", () => {
  const { page, badge } = setup("Inbox · Remail");
  badge.setCount(1);
  page.title = "Sign in · Remail";
  badge.clear();
  assert.equal(page.title, "Sign in · Remail");
});

test("waits for a title element", () => {
  const { page, badge } = setup("");
  badge.setCount(1);
  assert.equal(page.writes, 0);
  page.title = "Inbox · Remail";
  badge.sync();
  assert.equal(page.title, "(1) Inbox · Remail");
});
