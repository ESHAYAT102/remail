type StoredAddress = { email?: string };

type ThreadCandidate = {
  threadId: string;
  subject: string;
  from: unknown;
  to: unknown;
  cc: unknown;
  bcc: unknown;
  replyTo: unknown;
};

/** Header names are case-insensitive, and providers differ in how they store them. */
export function header(headers: Record<string, unknown> | null | undefined, name: string) {
  const key = Object.keys(headers ?? {}).find(
    (candidate) => candidate.toLowerCase() === name.toLowerCase(),
  );
  const value = key ? headers?.[key] : undefined;
  return typeof value === "string" ? value : "";
}

export function normalizeMessageId(value: string) {
  return value.trim().replace(/^<|>$/g, "").toLowerCase();
}

export function referencedMessageIds(
  headers: Record<string, unknown> | null | undefined,
) {
  const values = [header(headers, "in-reply-to"), header(headers, "references")];
  const ids = values.flatMap((value) => {
    const bracketed = value.match(/<[^>]+>/g);
    return bracketed ?? value.split(/[\s,]+/);
  });
  return [...new Set(ids.map(normalizeMessageId).filter(Boolean))];
}

export function normalizedThreadSubject(subject: string) {
  return subject
    .replace(/^\s*(?:(?:re|fw|fwd)\s*:\s*)+/i, "")
    .trim()
    .toLowerCase();
}

function addressEmails(value: unknown) {
  const entries = Array.isArray(value) ? value : value ? [value] : [];
  return entries.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const email = (entry as StoredAddress).email?.trim().toLowerCase();
    return email ? [email] : [];
  });
}

/**
 * Conversations, latest first, that a `Re:` from this sender could belong to:
 * the subject matches and the sender was already a participant.
 */
export function matchingReplyThreads(
  subject: string,
  sender: string,
  candidates: readonly ThreadCandidate[],
) {
  if (!/^\s*re\s*:/i.test(subject)) return [];
  const wantedSubject = normalizedThreadSubject(subject);
  const wantedSender = sender.trim().toLowerCase();
  const matches = candidates.filter((candidate) => {
    if (normalizedThreadSubject(candidate.subject) !== wantedSubject) return false;
    return [candidate.from, candidate.to, candidate.cc, candidate.bcc, candidate.replyTo]
      .flatMap(addressEmails)
      .includes(wantedSender);
  });
  return [...new Set(matches.map((candidate) => candidate.threadId))];
}

/**
 * For a reply without a resolvable reference. When several conversations match,
 * none is chosen: a separate conversation is easier to notice than a reply filed
 * under the wrong one.
 */
export function fallbackReplyThread(
  subject: string,
  sender: string,
  candidates: readonly ThreadCandidate[],
) {
  const threads = matchingReplyThreads(subject, sender, candidates);
  return threads.length === 1 ? threads[0] : null;
}
