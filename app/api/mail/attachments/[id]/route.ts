import { NextResponse } from "next/server";
import { attachmentDisposition } from "@/lib/mail/content-disposition";
import { getMailProvider } from "@/lib/mail/get-provider";
import { getSessionUser } from "@/lib/session";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  const url = new URL(_request.url);
  const filename = url.searchParams.get("filename") ?? "attachment";
  const provider = await getMailProvider(user, url.searchParams.get("account"));
  const file = await provider.getAttachment(id, filename);
  if (!file) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return new NextResponse(Buffer.from(file.bytes), {
    headers: {
      // The sender chose this value, and an invalid header fails the download.
      "Content-Type": /^[\w.+-]+\/[\w.+-]+(?:\s*;[\x20-\x7e]*)?$/.test(file.mimeType)
        ? file.mimeType
        : "application/octet-stream",
      "Content-Disposition": attachmentDisposition(file.filename),
      "Cache-Control": "private, no-store",
    },
  });
}
