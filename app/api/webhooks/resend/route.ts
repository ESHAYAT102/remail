import { NextResponse } from "next/server";
import { inArray } from "drizzle-orm";
import { Resend, type WebhookEventPayload } from "resend";
import { getDb } from "@/lib/db";
import { domains } from "@/lib/db/schema";
import {
  getUserResendCredentials,
  listResendCredentials,
} from "@/lib/data/resend-credentials";
import { describeError } from "@/lib/log-error";
import { ingestReceivedEmail } from "@/lib/resend/inbound";
import { webhookRouting } from "@/lib/resend/webhook-routing";

type Credentials = { userId: string; apiKey: string; webhookSecret: string };

/** Accounts can share a Resend team, so one signature may match several. */
function verifyWithAll(
  candidates: Credentials[],
  payload: string,
  headers: { id: string; timestamp: string; signature: string },
) {
  let failure: unknown = new Error("No Resend credentials found for this webhook.");
  let event: WebhookEventPayload | undefined;
  const userIds: string[] = [];
  for (const { userId, apiKey, webhookSecret } of candidates) {
    try {
      event = new Resend(apiKey).webhooks.verify({ payload, headers, webhookSecret });
      userIds.push(userId);
    } catch (error) {
      failure = error;
    }
  }
  if (!event) throw failure;
  return { event, userIds };
}

export async function POST(request: Request) {
  const payload = await request.text();
  const signature = {
    id: request.headers.get("svix-id") ?? "",
    timestamp: request.headers.get("svix-timestamp") ?? "",
    signature: request.headers.get("svix-signature") ?? "",
  };
  try {
    const routing = webhookRouting(payload);
    const owners = routing.domains.length
      ? await getDb().select().from(domains).where(inArray(domains.name, routing.domains))
      : [];

    // A Resend team can receive mail for domains that were never connected here.
    // Resend disables an endpoint that keeps failing, so accept such an event from
    // any connected account's webhook, and store nothing. Mail without a readable
    // recipient could belong to a user, so it is not skipped.
    if (routing.inbound && routing.domains.length && !owners.length) {
      verifyWithAll(await listResendCredentials(), payload, signature);
      console.info("resend/webhook skipped mail for an unconnected domain");
      return NextResponse.json({ received: true });
    }

    // Inbound mail creates data, so it must verify against the secret of an
    // account that owns a recipient domain and nobody else. One message can be
    // addressed to several hosted domains, each with its own account. Every other
    // event is only acknowledged, so a valid signature from any connected account is
    // enough. Events such as contact.* or domain.* have no address to route by.
    let candidates: Credentials[];
    let credentialsUnavailable = false;
    if (routing.inbound) {
      candidates = [];
      for (const userId of new Set(owners.map((owner) => owner.userId))) {
        try {
          const credentials = await getUserResendCredentials(userId);
          if (credentials) candidates.push({ userId, ...credentials });
          else credentialsUnavailable = true;
        } catch (error) {
          // One account's unreadable credentials must not block the others.
          console.error("resend/webhook credentials", describeError(error));
          credentialsUnavailable = true;
        }
      }
      if (!candidates.length) throw new Error("No Resend credentials found for this domain.");
    } else {
      candidates = await listResendCredentials(owners[0]?.userId);
    }

    const { event, userIds } = verifyWithAll(candidates, payload, signature);
    if (event.type === "email.received") {
      const { data } = event;
      const results = await Promise.allSettled(
        userIds.map((userId) => ingestReceivedEmail(data, userId)),
      );
      // Repeating a delivery is harmless, so any failure asks for a retry.
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
      if (credentialsUnavailable) {
        return new NextResponse("Webhook processing incomplete. Retry delivery.", { status: 503 });
      }
    }
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error("resend/webhook", describeError(error));
    return new NextResponse("Invalid or unprocessable webhook.", { status: 400 });
  }
}
