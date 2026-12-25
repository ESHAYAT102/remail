import { parseAddressList } from "@/lib/mail/addresses";
import { MAX_ATTACHMENTS_BYTES } from "@/lib/mail/attachment-limits";
import { MailError } from "@/lib/mail/errors";
import { isOnOwnDomain, isOwnAddress, ownAddressList } from "@/lib/mail/identity";
import { isSendableFrom } from "@/lib/mail/sender-aliases";
import type { Address, Attachment, ComposeInput, Message } from "@/lib/mail/types";
import { sanitizeEmailHtml } from "@/lib/render/sanitize";
import { htmlToPlainText } from "@/lib/resend/reply-content";
import type { SessionUser } from "@/lib/session";
import { listDemoDomains } from "./store";

function addressLine(addresses: Address[]) {
  return addresses.map(({ name, email }) => name ? `${name} <${email}>` : email).join(", ");
}

function plainHtml(text: string) {
  const escaped = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<div style="white-space:pre-wrap">${escaped}</div>`;
}

function forward(message: Message, original: Message) {
  const header = [
    "---------- Forwarded message ---------",
    `From: ${addressLine([original.from])}`,
    `Date: ${new Date(original.date).toUTCString()}`,
    `Subject: ${original.subject}`,
    `To: ${addressLine(original.to)}`,
    ...(original.cc?.length ? [`Cc: ${addressLine(original.cc)}`] : []),
  ].join("\n");
  const body = original.text || htmlToPlainText(original.html ?? "");
  if (message.html || original.html) {
    message.html = sanitizeEmailHtml([
      message.html || plainHtml(message.text ?? ""),
      plainHtml(header),
      original.html || plainHtml(body),
    ].join("<br>")).html;
  }
  message.text = [message.text, header, body].filter(Boolean).join("\n\n");
  const files = [...message.attachments, ...original.attachments];
  if (files.reduce((sum, file) => sum + file.size, 0) > MAX_ATTACHMENTS_BYTES) {
    throw new MailError("Attachments are larger than 25 MB together.");
  }
  for (const file of original.attachments) {
    // Fixture bytes are binary. JSON can only round-trip the Base64 form.
    const content = file.content;
    message.attachments.push({
      ...file,
      id: crypto.randomUUID(),
      content: typeof content === "string" || content === undefined
        ? content
        : Buffer.from(new Uint8Array(content)).toString("base64"),
    });
  }
}

export function demoMessage(
  user: SessionUser,
  mailbox: string,
  input: ComposeInput,
  id: string,
  threadId: string,
  original?: Message,
): Message {
  const email = (input.from ?? mailbox).trim().toLowerCase();
  const domains = [mailbox.split("@")[1], ...listDemoDomains(user.id).map((domain) => domain.name)];
  if (!isOwnAddress(email, ownAddressList(mailbox, user.email)) &&
      !(isSendableFrom(email) && isOnOwnDomain(email, domains))) {
    throw new MailError("Choose a sender on one of your domains.");
  }
  const attachments: Attachment[] = (input.attachments ?? []).map(({ data, ...file }) => ({
    ...file, id: crypto.randomUUID(), content: data,
  }));
  const message: Message = {
    id,
    threadId,
    sentByUser: true,
    from: { name: user.name, email },
    to: parseAddressList(input.to),
    cc: parseAddressList(input.cc),
    bcc: parseAddressList(input.bcc),
    date: new Date().toISOString(),
    subject: input.subject,
    snippet: "",
    text: input.text,
    html: input.html,
    attachments,
  };
  if (original) forward(message, original);
  message.snippet = message.text?.replace(/\s+/g, " ").slice(0, 180) || attachments[0]?.filename || "";
  return message;
}
