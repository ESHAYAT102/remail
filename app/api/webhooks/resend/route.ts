import { NextResponse } from "next/server";
import { inArray } from "drizzle-orm";
import { Resend } from "resend";
import { getDb } from "@/lib/db";
import { domains } from "@/lib/db/schema";
import {
  getUserResendCredentials,
  listResendCredentials,
} from "@/lib/data/resend-credentials";
import { ingestReceivedEmail } from "@/lib/resend/inbound";
import { webhookRouting } from "@/lib/resend/webhook-routing";

type Credentials = { apiKey: string; webhookSecret: string };

function verifyWithAny(
  candidates: Credentials[],
  payload: string,
  headers: { id: string; timestamp: string; signature: string },
) {
  let failure: unknown = new Error("No Resend credentials found for this webhook.");
  for (const { apiKey, webhookSecret } of candidates) {
    try {
      return new Resend(apiKey).webhooks.verify({ payload, headers, webhookSecret });
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

export async function POST(request: Request) {
  const payload = await request.text();
  try {
    const routing = webhookRouting(payload);
    const [owner] = routing.domains.length
      ? await getDb().select().from(domains).where(inArray(domains.name, routing.domains))
      : [];

    // Inbound mail creates data, so it must verify against the secret of the
    // account that owns the recipient domain and nobody else. Every other event
    // is only acknowledged, so a valid signature from any connected account is
    // enough. Events such as contact.* or domain.* have no address to route by.
    let candidates: Credentials[];
    if (routing.inbound) {
      const credentials = owner ? await getUserResendCredentials(owner.userId) : null;
      if (!credentials) throw new Error("No Resend credentials found for this domain.");
      candidates = [credentials];
    } else {
      candidates = await listResendCredentials(owner?.userId);
    }

    const event = verifyWithAny(candidates, payload, {
      id: request.headers.get("svix-id") ?? "",
      timestamp: request.headers.get("svix-timestamp") ?? "",
      signature: request.headers.get("svix-signature") ?? "",
    });
    if (event.type === "email.received") await ingestReceivedEmail(event.data);
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error("resend/webhook", error);
    return new NextResponse("Invalid or unprocessable webhook.", { status: 400 });
  }
}
