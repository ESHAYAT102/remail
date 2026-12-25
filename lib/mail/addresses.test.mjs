import assert from "node:assert/strict";
import test from "node:test";
import {
  invalidAddresses,
  isValidEmail,
  joinAddresses,
  parseAddressList,
  recipientError,
  splitAddresses,
  takeAddresses,
} from "./addresses.ts";

test("reads plain, named and quoted recipients", () => {
  assert.deepEqual(
    parseAddressList('ann@example.com, Ann Lee <ann@x.com>; "Lee, Ann" <lee@x.com>'),
    [
      { name: "", email: "ann@example.com" },
      { name: "Ann Lee", email: "ann@x.com" },
      { name: "Lee, Ann", email: "lee@x.com" },
    ],
  );
  assert.deepEqual(parseAddressList('"Ann \\"A\\" Lee" <ann@x.com>'), [
    { name: 'Ann "A" Lee', email: "ann@x.com" },
  ]);
});

test("an address inside a quoted name is never a recipient", () => {
  assert.deepEqual(
    parseAddressList('"boss@corp.com, Inc" <sales@corp.com>').map((item) => item.email),
    ["sales@corp.com"],
  );
});

test("splits recipients pasted without separators", () => {
  assert.deepEqual(splitAddresses("a@x.com b@x.com"), ["a@x.com", "b@x.com"]);
  assert.deepEqual(splitAddresses("a@x.com\nb@x.com"), ["a@x.com", "b@x.com"]);
  assert.deepEqual(splitAddresses("Ann <a@x.com> Bob <b@x.com>"), [
    "Ann <a@x.com>",
    "Bob <b@x.com>",
  ]);
});

test("a stray quote does not swallow later recipients", () => {
  assert.deepEqual(splitAddresses('"Ann <a@x.com>, b@x.com'), [
    '"Ann <a@x.com>',
    "b@x.com",
  ]);
});

test("validates addresses", () => {
  for (const good of ["a@x.com", "first.last+tag@sub.example.co", "o'neil@x.ie", "ü@bücher.de"]) {
    assert.equal(isValidEmail(good), true, good);
  }
  for (const bad of ["", "ann", "ann@", "@x.com", "a@x", "a b@x.com", "a@x..com", ".a@x.com", "a..b@x.com", "a@-x.com", "a@x.com>"]) {
    assert.equal(isValidEmail(bad), false, bad);
  }
  assert.deepEqual(invalidAddresses("Doe, Jane <jane@x.com>"), ["Doe"]);
  assert.deepEqual(invalidAddresses("Jane jane@x.com"), ["Jane jane@x.com"]);
});

test("names the field and the entry to fix", () => {
  assert.equal(recipientError({ to: "a@x.com" }), null);
  assert.deepEqual(recipientError({ to: " , " }), { field: "to", message: "Add a recipient." });
  const problem = recipientError({ to: "a@x.com", bcc: "b@x.com, bob" });
  assert.equal(problem?.field, "bcc");
  assert.match(problem?.message ?? "", /“bob”/);
});

test("joins recipients once each, ignoring case and names", () => {
  assert.equal(
    joinAddresses(["Ann <A@x.com>", "a@X.com", "b@x.com"]),
    "Ann <A@x.com>, b@x.com",
  );
});

test("typing a quoted name waits for its closing quote", () => {
  assert.deepEqual(takeAddresses('"Lee, An'), { committed: [], rest: '"Lee, An' });
  assert.deepEqual(takeAddresses('"Lee, Ann" <a@x.com>,'), {
    committed: ['"Lee, Ann" <a@x.com>'],
    rest: "",
  });
  assert.deepEqual(takeAddresses("a@x.com, b@"), { committed: ["a@x.com"], rest: "b@" });
  assert.deepEqual(takeAddresses("a@x.com", true), { committed: ["a@x.com"], rest: "" });
});
