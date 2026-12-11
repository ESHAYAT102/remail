export function emailDomain(value: string) {
  const email = value.match(/<?([^<>\s]+@[^<>\s]+)>?$/)?.[1] ?? value;
  return email.split("@").at(-1)?.toLowerCase().replace(/\.$/, "");
}

type Envelope = {
  type?: unknown;
  data?: { from?: unknown; to?: unknown; received_for?: unknown };
};

function strings(value: unknown) {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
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
  const addresses = inbound
    ? [...strings(data.to), ...strings(data.received_for)]
    : typeof data.from === "string"
      ? [data.from]
      : [];
  const domains = [
    ...new Set(
      addresses
        .map(emailDomain)
        .filter((value): value is string => Boolean(value)),
    ),
  ];
  return { type, inbound, domains };
}
