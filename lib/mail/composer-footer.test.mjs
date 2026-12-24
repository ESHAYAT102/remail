import assert from "node:assert/strict";
import test from "node:test";
import {
  addRemailFooter,
  emptyComposeInput,
  hasAuthoredComposeContent,
  hasAuthoredComposeText,
  REMAIL_FOOTER_TEXT,
} from "./composer-footer.ts";

test("prefills the Remail footer only when the preference is enabled", () => {
  assert.equal(emptyComposeInput(true).text, `\n\n${REMAIL_FOOTER_TEXT}`);
  assert.equal(emptyComposeInput(false).text, "");
  assert.equal(addRemailFooter("", true), `\n\n${REMAIL_FOOTER_TEXT}`);
  assert.equal(addRemailFooter("Reply\n", true), `Reply\n\n${REMAIL_FOOTER_TEXT}`);
  assert.equal(addRemailFooter("Reply", false), "Reply");
});

test("does not count the default footer as authored message content", () => {
  assert.equal(hasAuthoredComposeText(""), false);
  assert.equal(hasAuthoredComposeText(`\n\n${REMAIL_FOOTER_TEXT}`), false);
  assert.equal(hasAuthoredComposeText(`Hello\n\n${REMAIL_FOOTER_TEXT}`), true);
});

test("recognizes authored HTML when the plain-text mirror is empty", () => {
  assert.equal(
    hasAuthoredComposeContent({ text: "", html: "<p><b>Hello</b></p>" }),
    true,
  );
  assert.equal(
    hasAuthoredComposeContent({
      text: `\n\n${REMAIL_FOOTER_TEXT}`,
      html: `<div><p></p><p>${REMAIL_FOOTER_TEXT}</p></div>`,
    }),
    false,
  );
  assert.equal(
    hasAuthoredComposeContent({ text: "", html: "<p><br></p><style>p{color:red}</style>" }),
    false,
  );
  assert.equal(
    hasAuthoredComposeContent({ text: "", html: '<p><img src="https://example.com/a.png"></p>' }),
    true,
  );
});
