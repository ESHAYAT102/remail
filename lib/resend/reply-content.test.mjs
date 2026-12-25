import assert from "node:assert/strict";
import test from "node:test";
import {
  stripHtmlReplyHistory,
  stripPlainTextReplyHistory,
} from "./reply-content.ts";

test("strips Gmail plain-text reply history", () => {
  assert.equal(
    stripPlainTextReplyHistory(
      "Hey, how are you?\n\nOn Fri, Sep 4, 2026 at 5:44 PM Me <me@example.com> wrote:\n> Hey there!",
    ),
    "Hey, how are you?",
  );
});

test("strips a trailing plain-text quote without an attribution", () => {
  assert.equal(
    stripPlainTextReplyHistory("New answer\n\n> Previous message\n> second line"),
    "New answer",
  );
});

test("strips Gmail quoted HTML", () => {
  assert.equal(
    stripHtmlReplyHistory(
      '<div dir="ltr">Hey, how are you?</div><div class="gmail_quote gmail_quote_container">Old mail</div>',
    ),
    '<div dir="ltr">Hey, how are you?</div>',
  );
});

test("keeps text written beneath or between quoted lines", () => {
  for (const text of [
    "On Fri, Sep 4, 2026 Me <me@example.com> wrote:\n> Hey there!\n\nMy answer",
    "> First question\nYes\n> Second question\nNo",
    "> Only a quote",
  ]) {
    assert.equal(stripPlainTextReplyHistory(text), text);
  }
});

test("keeps forwards, quote-only mail and text around a blockquote", () => {
  for (const html of [
    '<div dir="ltr"><br><div class="gmail_quote"><div>---------- Forwarded message ---------</div>Body</div></div>',
    '<div dir="ltr">FYI</div><div class="gmail_quote">---------- Forwarded message ---------<div>Body</div></div>',
    "<p>Intro</p><blockquote>A quotation</blockquote><p>The rest</p>",
    '<div class="gmail_quote">Quote<div>nested</div></div><div>Bottom reply</div>',
    "<blockquote>Only a quote</blockquote>",
  ]) {
    assert.equal(stripHtmlReplyHistory(html), html);
  }
});

test("strips Apple Mail history split across two blockquotes", () => {
  assert.equal(
    stripHtmlReplyHistory(
      '<div>Sure<div><br><blockquote type="cite"><div>On Friday, Me wrote:</div></blockquote></div><br><blockquote type="cite"><div>Old</div></blockquote></div>',
    ),
    "<div>Sure<div><br>",
  );
});
