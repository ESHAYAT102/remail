import assert from "node:assert/strict";
import test from "node:test";
import { emailDomain, webhookRouting } from "./webhook-routing.ts";

test("routes inbound mail by recipient domain", () => {
  assert.deepEqual(
    webhookRouting(
      JSON.stringify({
        type: "email.received",
        data: {
          from: "Someone <someone@gmail.com>",
          to: ["Me <me@Eshayat.com>"],
          received_for: ["alias@eshayat.com", "other@nooreyah.com."],
        },
      }),
    ),
    {
      type: "email.received",
      inbound: true,
      domains: ["eshayat.com", "nooreyah.com"],
    },
  );
});

test("routes outbound events by sender domain, not the external recipient", () => {
  for (const type of ["email.sent", "email.delivered", "email.bounced"]) {
    assert.deepEqual(
      webhookRouting(
        JSON.stringify({
          type,
          data: {
            from: "Eshayat Al-Wasiu <hello@eshayat.com>",
            to: ["someone@gmail.com"],
          },
        }),
      ),
      { type, inbound: false, domains: ["eshayat.com"] },
    );
  }
});

test("events without any address route to no domain instead of throwing", () => {
  for (const event of [
    { type: "contact.created", data: { id: "c_1" } },
    { type: "domain.updated" },
    { type: "email.sent", data: { from: 42, to: "not-an-array" } },
  ]) {
    assert.deepEqual(webhookRouting(JSON.stringify(event)).domains, []);
  }
});

test("extracts domains from bare and display-name addresses", () => {
  assert.equal(emailDomain("a@Example.COM"), "example.com");
  assert.equal(emailDomain("Name <a@example.com>"), "example.com");
  assert.equal(emailDomain("a@example.com."), "example.com");
  assert.equal(emailDomain(" Name <a@example.com> "), "example.com");
  assert.equal(emailDomain("a@example.com (work)"), "example.com");
  assert.equal(emailDomain("Name <a@example.com> (b@other.com)"), "example.com");
  assert.equal(emailDomain('"b@other.com" <a@example.com>'), "example.com");
  assert.equal(emailDomain("undisclosed recipients"), undefined);
});
