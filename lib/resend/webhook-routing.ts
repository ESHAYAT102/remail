/**
 * Tolerates spaces and comments around an address. A hosted domain that is
 * misread looks unconnected, and mail for unconnected domains is not kept.
 */
export function emailDomain(value: string) {
  const address = value.match(/<([^<>]*@[^<>]*)>[^<>]*$/)?.[1] ?? value;
  const domain = address.replace(/\([^()]*\)/g, "").match(/@([^\s<>@(),;:"]+)[^@]*$/)?.[1];
  return domain?.toLowerCase().replace(/\.$/, "");
}

type Envelope = {
  type?: unknown;
  data?: Recipients & { from?: unknown };
};

type Recipients = { to?: unknown; received_for?: unknown; cc?: unknown; bcc?: unknown };

function strings(value: unknown) {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function domainsOf(addresses: string[]) {
  return [
    ...new Set(
      addresses
        .map(emailDomain)
        .filter((value): value is string => Boolean(value)),
    ),
  ];
}

/** On a shared team the visible recipients may differ from actual delivery.
 * Older events without an envelope may only name the hosted address in Cc. */
export function recipientDomains(data: Recipients) {
  const envelope = strings(data.received_for);
  return domainsOf(envelope.length ? envelope : [data.to, data.cc, data.bcc].flatMap(strings));
}

/**
 * Works out which domains identify the account a webhook belongs to.
 *
 * Inbound mail is routed by its recipient domains. Every other event (sent,
 * delivered, bounced, contact.*, domain.*, ...) is about mail or objects the
 * account owns, so the recipient is someone else's domain and is no use: those
 * events are routed by the sender domain when they have one.
 */
export function webhookRouting(payload: string) {
  const envelope = JSON.parse(payload) as Envelope;
  const data = envelope.data ?? {};
  const type = typeof envelope.type === "string" ? envelope.type : "";
  const inbound = type === "email.received";
  const domains = inbound
    ? recipientDomains(data)
    : domainsOf(typeof data.from === "string" ? [data.from] : []);
  return { type, inbound, domains };
}
