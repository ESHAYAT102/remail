import { NextResponse } from "next/server";
import { syncReceivedEmails } from "@/lib/resend/inbound";
import { getSessionUser } from "@/lib/session";

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const input: unknown = await request.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return NextResponse.json({ error: "Invalid sync request." }, { status: 400 });
  }
  const cursor = "cursor" in input ? input.cursor : undefined;
  if (cursor !== undefined && (typeof cursor !== "string" || !/^[\w-]{1,128}$/.test(cursor))) {
    return NextResponse.json({ error: "Invalid sync cursor." }, { status: 400 });
  }

  try {
    return NextResponse.json(await syncReceivedEmails(user.id, cursor));
  } catch (error) {
    // Provider errors may include recipient details or signed attachment URLs.
    console.error("mail/sync", error instanceof Error ? error.name : "UnknownError");
    return NextResponse.json(
      { error: "Unable to sync mail. Please try again." },
      { status: 502 },
    );
  }
}
