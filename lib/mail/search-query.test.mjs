import assert from "node:assert/strict";
import test from "node:test";
import { parseSearchQuery } from "./search-query.ts";

test("filters, quoted phrases and plain words are separated", () => {
  assert.deepEqual(
    parseSearchQuery('From:Meta to:me@x.com subject:"Log In" has:attachment is:unread code "two words"'),
    {
      terms: ["code", "two words"],
      from: ["meta"],
      to: ["me@x.com"],
      subject: ["log in"],
      hasAttachment: true,
      unread: true,
      anywhere: false,
    },
  );
});

test("dates and in:anywhere are recognized only when complete", () => {
  assert.deepEqual(
    parseSearchQuery("after:2026-01-01 after:2026-02-01 before:2026-04-01 before:2026-03-01 IN:Anywhere x"),
    {
      terms: ["x"], from: [], to: [], subject: [], hasAttachment: false, unread: false,
      after: "2026-02-01", before: "2026-03-01", anywhere: true,
    },
  );
  const literal = "after:2026-02-30 before:yesterday after:2026-1-1 before:0000-01-01 in:inbox in:";
  const parsed = parseSearchQuery(literal);
  assert.deepEqual(parsed.terms, literal.split(" "));
  assert.equal(parsed.after ?? parsed.before, undefined);
});

test("unknown or incomplete filters are searched for literally", () => {
  const terms = (value) => parseSearchQuery(value).terms;
  assert.deepEqual(terms("https://x.com/a has:cheese is:read re: from:"), [
    "https://x.com/a", "has:cheese", "is:read", "re:", "from:",
  ]);
  assert.deepEqual(terms(undefined), []);
  assert.deepEqual(terms("  "), []);
});
