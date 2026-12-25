export type ParsedSearch = {
  /** Every term must match somewhere in the sender, recipients, subject or body. */
  terms: string[];
  from: string[];
  to: string[];
  subject: string[];
  hasAttachment: boolean;
  unread: boolean;
  /** Start of a UTC day, as YYYY-MM-DD. Mail on that day is included. */
  after?: string;
  /** Start of a UTC day, as YYYY-MM-DD. Mail on that day is not included. */
  before?: string;
  /** Search every folder except drafts, spam and trash. */
  anywhere: boolean;
};

const TOKEN = /(?:(from|to|subject|has|is|before|after|in):)?(?:"([^"]*)"|(\S+))/gi;

function isDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "0001") return false;
  const date = new Date(`${value}T00:00:00Z`);
  // An impossible day such as 2026-02-30 would otherwise roll over.
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/**
 * Parses `from:meta subject:"log in" has:attachment is:unread in:anywhere
 * after:2026-01-01 before:2026-02-01 invoice`.
 * Anything that is not a complete, known filter is searched for literally, so
 * text such as `re:` or a URL keeps working.
 */
export function parseSearchQuery(value: string | undefined): ParsedSearch {
  const parsed: ParsedSearch = {
    terms: [],
    from: [],
    to: [],
    subject: [],
    hasAttachment: false,
    unread: false,
    anywhere: false,
  };
  for (const match of (value ?? "").matchAll(TOKEN)) {
    const operator = match[1]?.toLowerCase();
    const text = (match[2] ?? match[3] ?? "").trim().toLowerCase();
    if (!text) continue;
    if (operator === "from" || operator === "to" || operator === "subject") {
      parsed[operator].push(text);
    } else if (operator === "has" && /^attachments?$/.test(text)) {
      parsed.hasAttachment = true;
    } else if (operator === "is" && text === "unread") {
      parsed.unread = true;
    } else if (operator === "in" && text === "anywhere") {
      parsed.anywhere = true;
    } else if (operator === "after" && isDate(text)) {
      // Every filter applies, so the narrowest range wins.
      if (!parsed.after || text > parsed.after) parsed.after = text;
    } else if (operator === "before" && isDate(text)) {
      if (!parsed.before || text < parsed.before) parsed.before = text;
    } else {
      parsed.terms.push(operator ? match[0].toLowerCase() : text);
    }
  }
  return parsed;
}
