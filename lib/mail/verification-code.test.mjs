import assert from "node:assert/strict";
import test from "node:test";
import { findVerificationCode } from "./verification-code.ts";

test("finds common sign-in codes", () => {
  for (const [subject, text, expected] of [
    ["Use 123456 to log into Instagram", "", "123456"],
    ["654321 is your X verification code", "", "654321"],
    ["Your login verification code", "A new login needs a code.\n\nVerification code:\n\n482913\n\nExpires soon.", "482913"],
    ["Sign in", "Your code is 482 913.", "482913"],
    ["Confirm your email", "Your confirmation code is: AB12CD", "AB12CD"],
    ["Your one-time password", "Your OTP:001234", "001234"],
    ["OTP: 654-321", "Your sign-in code is 654321", "654321"],
    ["Login", "Your PIN is 0246", "0246"],
    ["Verify your email", "Code: 301201", "301201"],
  ]) {
    assert.equal(findVerificationCode(subject, text), expected, subject);
  }
});

test("ignores numbers that are not codes", () => {
  for (const [subject, text] of [
    ["Invoice 482913", "Total due: 1200.50"],
    ["Order #482913 confirmed", "Your order code of conduct 2026"],
    ["New login", "Your account was accessed on 2026-12-20 from 10.0.0.1"],
    ["Discount", "Get 35 percent off with code WINTER"],
    ["Your 2026 review", undefined],
    ["Your promo code is SAVE20", "Use code 123456 to save."],
    ["Coupon code: 123456", "Your discount code is DEAL2026."],
    ["Order confirmation", "Your order code is 123456"],
    ["Check your account security", "Error code: 123456"],
    ["Security notice", "Your postal code is 12345"],
    ["Payment", "Use 123456 to confirm your order."],
    ["AB12CD is your referral code", "Your code is 123456."],
    ["Verification code: 2026-12-20", "Verification code: 1200.50"],
    ["Login", "Verification code 123456@example.test"],
    ["Your verification code is 123456", "Your verification code is 678901"],
    ["Re: Your verification code", "Thanks!\n> Your verification code is 123456"],
  ]) {
    assert.equal(findVerificationCode(subject, text), null, subject);
  }
});
