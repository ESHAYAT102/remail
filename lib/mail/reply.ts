import { joinAddresses, parseAddress } from "./addresses.ts";
import { addRedaktFooter } from "./composer-footer.ts";
import { isOnOwnDomain, isOwnAddress } from "./identity.ts";
import type { Address, ComposeInput, Message } from "./types";

export type ReplyMode = "reply" | "replyAll" | "forward";

export type ReplyIdentity = {
  /** Addresses known to be the user's. */
  ownEmails: readonly string[];
  /** Domains whose mail is delivered to this mailbox. */
  ownDomains?: readonly string[];
  defaultFrom: string;
};

/** Older sent mail stored the whole "Name <address>" string as the address. */
function emails(addresses: readonly Address[] = []) {
  return addresses.map((address) => parseAddress(address.email).email);
}

export function draftFromMessage(
  mode: ReplyMode,
  message: Message,
  identity: ReplyIdentity,
  includeRedaktFooter = true,
): ComposeInput {
  const { ownEmails, ownDomains = [], defaultFrom } = identity;
  const isMine = (email: string) =>
    isOwnAddress(email, ownEmails) || isOnOwnDomain(email, ownDomains);
  const [sender] = emails([message.from]);
  const received = emails([...message.to, ...(message.cc ?? [])]);
  const fromSelf = message.sentByUser ?? isMine(sender);

  // Reply from the address the mail was sent to or, for the user's own
  // message, the one it was sent from. Mail only sends from a hosted domain.
  const canSendFrom = (email: string) =>
    isOnOwnDomain(email, [
      ...ownDomains,
      defaultFrom.slice(defaultFrom.lastIndexOf("@") + 1),
    ]);
  const candidates = (fromSelf ? [sender] : received).filter(canSendFrom);
  const from =
    candidates.find((email) => isOwnAddress(email, ownEmails)) ??
    candidates.find((email) => isMine(email)) ??
    defaultFrom;
  const text = addRedaktFooter("", includeRedaktFooter);

  if (mode === "forward") {
    // The server adds the original message and its attachments.
    return {
      from,
      to: "",
      cc: "",
      bcc: "",
      subject: /^fwd?:/i.test(message.subject)
        ? message.subject
        : `Fwd: ${message.subject}`,
      text,
      forwardOf: message.id,
    };
  }

  const replyTo = emails(message.replyTo).filter(Boolean);
  const external = replyTo.filter((email) => !isMine(email));
  // Never redirect a reply to From when Reply-To explicitly points elsewhere.
  const senders = external.length ? external : replyTo.length ? replyTo : [sender];
  const others = received.filter((email) => !isMine(email));
  // Replying to your own message goes back to the people it was sent to.
  const recipients = fromSelf
    ? others
    : mode === "replyAll"
      ? [...senders, ...others]
      : senders;
  return {
    from,
    to: joinAddresses(recipients.length > 0 ? recipients : [sender]),
    cc: "",
    bcc: "",
    subject: /^re:/i.test(message.subject)
      ? message.subject
      : `Re: ${message.subject}`,
    text,
    inReplyTo: message.id,
    threadId: message.threadId,
  };
}

type Audience = Pick<ComposeInput, "to" | "cc" | "bcc">;
export type ReplyAudiences = Partial<Record<ReplyMode, Audience>>;

/** Keep each mode's recipients separate. In particular a forward must never
 * inherit a reply's recipients (including hidden Bcc), or vice versa. */
export function switchReplyMode(
  current: ComposeInput,
  previousMode: ReplyMode,
  nextMode: ReplyMode,
  defaults: ComposeInput,
  audiences: ReplyAudiences,
) {
  const { to, cc, bcc } = current;
  const next = audiences[nextMode] ?? defaults;
  return {
    audiences: { ...audiences, [previousMode]: { to, cc, bcc } },
    draft: {
      ...current,
      to: next.to,
      cc: next.cc,
      bcc: next.bcc,
      subject: defaults.subject,
      inReplyTo: defaults.inReplyTo,
      threadId: defaults.threadId,
      forwardOf: defaults.forwardOf,
    },
  };
}
