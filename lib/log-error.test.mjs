import assert from "node:assert/strict";
import test from "node:test";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { describeError } from "./log-error.ts";

test("query errors keep their code but not their parameters", () => {
  const cause = Object.assign(new Error("duplicate key"), { code: "23505" });
  const described = describeError(new DrizzleQueryError("insert", ["PRIVATE"], cause));
  assert.equal(described.code, "23505");
  assert.doesNotMatch(JSON.stringify(described), /PRIVATE/);
  const nested = new Error("Outer", { cause: new DrizzleQueryError("insert", ["PRIVATE"], cause) });
  assert.doesNotMatch(JSON.stringify(describeError(nested)), /PRIVATE/);
  assert.deepEqual(describeError("PRIVATE"), { name: "UnknownError" });
});
