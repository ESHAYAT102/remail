import assert from "node:assert/strict";
import test from "node:test";
import { draftFromMessage } from "./reply.ts";

const identity = {
  ownEmails: ["rahi@mine.test", "rahi@gmail.test"],
  ownDomains: ["mine.test"],
  defaultFrom: "rahi@mine.test",
};
const person = (email, name = "") => ({ name, email });
const message = (overrides) => ({
  id: "message-1",
  threadId: "thread-1",
  from: person("customer@x.test"),
  to: [person("rahi@mine.test")],
  date: "2026-01-01T00:00:00.000Z",
  subject: "Hi",
  snippet: "",
  attachments: [],
  ...overrides,
});
const draft = (mode, overrides, who = identity) =>
  draftFromMessage(mode, message(overrides), who, false);

test("replies from the owned address that received the mail", () => {
  const reply = draft("reply", { to: [person("Support@mine.test")] });
  assert.equal(reply.from, "Support@mine.test");
  assert.equal(reply.to, "customer@x.test");
  assert.equal(reply.inReplyTo, "message-1");
  assert.equal(reply.threadId, "thread-1");
});

test("never sends from an address that is not on a hosted domain", () => {
  assert.equal(
    draft("reply", { to: [person("rahi@gmail.test")] }).from,
    "rahi@mine.test",
  );
});

test("reply all leaves out every address of the user's", () => {
  const reply = draft("replyAll", {
    to: [person("support@mine.test"), person("RAHI@mine.test"), person("bob@x.test")],
    cc: [person("sales@mine.test"), person("Customer@x.test")],
  });
  assert.equal(reply.to, "customer@x.test, bob@x.test");
});

test("sharing a domain the mailbox does not host is not ownership", () => {
  const reply = draft("replyAll", {
    to: [person("rahi@mine.test"), person("friend@gmail.test")],
  });
  assert.equal(reply.to, "customer@x.test, friend@gmail.test");
});

test("replying to your own message keeps its sender and recipients", () => {
  for (const mode of ["reply", "replyAll"]) {
    const reply = draft(mode, {
      sentByUser: true,
      from: person("support@mine.test"),
      to: [person("customer@x.test")],
    });
    assert.equal(reply.from, "support@mine.test");
    assert.equal(reply.to, "customer@x.test");
  }
});

test("mail that forges the user's address is answered to its sender", () => {
  const reply = draft("reply", {
    sentByUser: false,
    from: person("ceo@mine.test"),
    to: [person("rahi@mine.test"), person("bob@x.test")],
  });
  assert.equal(reply.to, "ceo@mine.test");
});

test("honors Reply-To and reads addresses stored with a name", () => {
  assert.equal(
    draft("reply", { replyTo: [person("desk@x.test")] }).to,
    "desk@x.test",
  );
  assert.equal(
    draft("replyAll", { to: [person("Me <rahi@mine.test>"), person("Bob <bob@x.test>")] }).to,
    "customer@x.test, bob@x.test",
  );
});

test("a note to yourself can be answered", () => {
  assert.equal(draft("reply", { from: person("rahi@mine.test") }).to, "rahi@mine.test");
});

test("a forward names its original and is not a reply", () => {
  const forward = draft("forward", { html: "<p>Invoice</p>" });
  assert.equal(forward.forwardOf, "message-1");
  assert.equal(forward.inReplyTo, undefined);
  assert.equal(forward.threadId, undefined);
  assert.equal(forward.subject, "Fwd: Hi");
  assert.equal(forward.to, "");
});
