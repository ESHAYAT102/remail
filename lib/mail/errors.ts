/** Message is shown to the person sending. Anything else stays server-side. */
export class MailError extends Error {}

/** Delivery may already have happened; retry only with the same send ID. */
export class UncertainSendError extends MailError {}
