import { NextResponse } from "next/server";
import { consumeComposeAttachments } from "@/lib/data/compose-attachments";
import { composeFromRequest, queuedAttachments } from "@/lib/mail/compose";
import { MailError, UncertainSendError } from "@/lib/mail/errors";
import { getMailProvider } from "@/lib/mail/get-provider";
import { describeError } from "@/lib/log-error";
import { getSessionUser } from "@/lib/session";

export async function POST(request: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const { input, attachmentUploadIds } = await composeFromRequest(request);
    const accountId = new URL(request.url).searchParams.get("account") ?? "";
    if (attachmentUploadIds.length) {
      input.attachments = await consumeComposeAttachments(user, accountId, attachmentUploadIds);
    }
    if (!input.to) {
      return NextResponse.json({ error: "Add a recipient." }, { status: 400 });
    }
    const provider = await getMailProvider(user, accountId);
    if (input.draftVersion && input.draftId) {
      const draft = await provider.getThread(input.draftId);
      // A successful earlier attempt may already have removed the draft.
      if (!draft && input.sendId) {
        const sent = await provider.findSentByRequest?.(input.sendId);
        if (sent) return NextResponse.json(sent);
      }
      input.attachments = queuedAttachments(input, draft);
    }
    const result = await provider.send(input);
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof UncertainSendError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    if (error instanceof MailError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("mail/send", describeError(error));
    return NextResponse.json(
      { error: "Unable to send. Check your connection and try again." },
      { status: 500 },
    );
  }
}
