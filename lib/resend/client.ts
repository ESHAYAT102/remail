import "server-only";

import { Resend } from "resend";
import { getUserResendCredentials } from "@/lib/data/resend-credentials";
import { MailError } from "@/lib/mail/errors";

const responseStatuses = new WeakMap<object, number>();

export function resendErrorStatus(error: { statusCode: number | null }) {
  return responseStatuses.get(error) ?? error.statusCode;
}

export async function getResend(userId: string) {
  const credentials = await getUserResendCredentials(userId);
  if (!credentials) throw new MailError("Connect Resend before managing email.");
  return createResendClient(credentials.apiKey);
}

export function createResendClient(apiKey: string) {
  const client = new Resend(apiKey);
  // Resend 6 logs raw provider responses in development and has no logger
  // option. Use the application's redacted logging at the call sites instead.
  Object.defineProperty(client, "logError", {
    value: (error: unknown, _path: string, status?: number) => {
      if (error && typeof error === "object" && status !== undefined) {
        responseStatuses.set(error, status);
      }
    },
  });
  return client;
}

export function unwrapResend<T>(result: { data: T | null; error: { message: string } | null }) {
  if (result.error || !result.data) {
    throw new MailError(result.error?.message ?? "Resend returned an empty response.");
  }
  return result.data;
}
