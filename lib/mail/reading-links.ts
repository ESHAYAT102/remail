import { isValidEmail } from "./addresses.ts";
import type { Message } from "./types";

// Reject controls, directional overrides and backslashes before URL parsers
// can silently remove them or reinterpret the authority.
const UNSAFE = /[\s\p{Cc}\p{Cf}\\<>"]|%0[0ad]|%(?![\da-f]{2})/iu;

function webLink(value: string) {
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || /[@%]/.test(authority) || UNSAFE.test(value)) return;
  try {
    const url = new URL(value);
    if (url.hostname && !url.username && !url.password) return url.href;
  } catch {
    // Leave malformed addresses as ordinary message text.
  }
}

/** One visible recipient. Never let the query add recipients or mail headers. */
function mailLink(value: string) {
  if (UNSAFE.test(value) || value.includes("#")) return;
  const [recipient, query] = value.slice("mailto:".length).split(/\?(.*)/);
  try {
    const address = decodeURIComponent(recipient);
    if (!/^[a-z0-9.!$'*+_~=-]+@[a-z0-9.-]+$/i.test(address) || !isValidEmail(address)) return;
    const fields = new Map<string, string>();
    for (const part of query ? query.split("&") : []) {
      const field = /^(subject|body)=(.*)$/i.exec(part);
      if (!field) return;
      const name = field[1].toLowerCase();
      const text = decodeURIComponent(field[2]);
      if (fields.has(name) || /[\p{Cc}\p{Cf}]|%[\da-f]{2}/iu.test(text)) return;
      fields.set(name, encodeURIComponent(text));
    }
    const params = [...fields].map(([key, text]) => `${key}=${text}`).join("&");
    return `mailto:${address}${params ? `?${params}` : ""}`;
  } catch {
    return;
  }
}

/** RFC 2369 alternatives. Only the stored List-Unsubscribe field belongs here. */
export function parseListUnsubscribe(value: string): Message["unsubscribe"] {
  const header = value.replace(/\r\n[ \t]+/g, " ");
  if (/[\r\n]/.test(header)) return;
  const options: NonNullable<Message["unsubscribe"]> = {};
  for (const match of header.matchAll(/(?:^|,)\s*<([^<>]+)>\s*(?=,|$)/g)) {
    const target = match[1].trim();
    if (/^https:\/\//i.test(target)) {
      const url = webLink(target);
      if (url) options.url ??= url;
    } else if (/^mailto:/i.test(target)) {
      const mailto = mailLink(target);
      if (mailto) options.mailto ??= mailto;
    }
  }
  if (options.url || options.mailto) return options;
}

const CANDIDATE = /(?<=^|[\s<({"'“‘\[])(?:https?:\/\/|www\.|mailto:|[a-z0-9.!$'*+_~=-]{1,64}@)[^\s<>“”‘’"]+/gi;

function trimPunctuation(value: string) {
  // Keep balanced parentheses in paths such as /wiki/Function_(mathematics).
  const unmatched = { ")": 0, "]": 0, "}": 0 };
  for (const ch of value) {
    if (ch === "(") unmatched[")"]--;
    if (ch === "[") unmatched["]"]--;
    if (ch === "{") unmatched["}"]--;
    if (ch === ")" || ch === "]" || ch === "}") unmatched[ch]++;
  }
  let end = value.length;
  while (end) {
    const ch = value[end - 1];
    if (ch === ")" || ch === "]" || ch === "}") {
      if (unmatched[ch]-- <= 0) break;
    } else if (!/[.,;:!?'…]/.test(ch)) break;
    end--;
  }
  return value.slice(0, end);
}

/** Return only validated spans; React renders every other character as text. */
export function* plainTextLinks(text: string) {
  for (const match of text.matchAll(CANDIDATE)) {
    const label = trimPunctuation(match[0]);
    const href = /^https?:\/\//i.test(label)
      ? webLink(label)
      : /^www\./i.test(label)
        ? webLink(`https://${label}`)
        : mailLink(/^mailto:/i.test(label) ? label : `mailto:${label}`);
    if (href) yield { index: match.index, label, href };
  }
}
