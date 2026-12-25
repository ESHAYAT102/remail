import assert from "node:assert/strict";
import test from "node:test";
import { attachmentDisposition } from "./content-disposition.ts";

test("any filename produces a valid header", () => {
  for (const name of ["report.pdf", "日本.pdf", "Shot at 4.06\u202fPM.png", 'a"b\\c\r\nX: y.txt', "\ud800.txt", ""]) {
    const value = attachmentDisposition(name);
    assert.equal(new Headers({ "Content-Disposition": value }).get("content-disposition"), value);
  }
  assert.match(attachmentDisposition("日本.pdf"), /filename="__\.pdf"; filename\*=UTF-8''%E6%97%A5%E6%9C%AC\.pdf$/);
});
