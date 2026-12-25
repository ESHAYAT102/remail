import { isValidEmail, parseAddress, splitAddresses } from "./addresses.ts";
import type { Address } from "./types";

/** A comma inside a quoted display name is part of the current recipient. */
export function recipientAtCaret(value: string, caret: number) {
  let start = 0;
  let end = value.length;
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const char = value[i];
    if (quoted && char === "\\") {
      i++;
      continue;
    }
    if (char === '"') quoted = !quoted;
    if (quoted) continue;
    if (/[,;\r\n]/.test(char)) {
      if (i >= caret) {
        end = i;
        break;
      }
      start = i + 1;
    } else if (char === ">") {
      if (i >= caret) {
        end = i + 1;
        break;
      }
      start = i + 1;
    }
  }
  const prefix = value.slice(start, caret).trim();
  const query = prefix.slice(prefix.lastIndexOf("<") + 1)
    .replace(/^"|"$/g, "").replace(/\\(.)/g, "$1").trim();
  return { before: value.slice(0, start), query, after: value.slice(end) };
}

export function formatRecipient({ name, email }: Address) {
  if (!name) return email;
  const label = /[,;<>\\"]/.test(name) ? `"${name.replace(/["\\]/g, "\\$&")}"` : name;
  return `${label} <${email}>`;
}

export function recipientSuggestions(
  contacts: readonly Address[],
  token: ReturnType<typeof recipientAtCaret>,
  selected: readonly string[],
) {
  const query = token.query.toLowerCase();
  // Never let Enter or Tab silently complete a valid address to a different one.
  if (!query || isValidEmail(query)) return [];
  const seen = new Set(
    [...selected, ...splitAddresses(token.before), ...splitAddresses(token.after)]
      .map((item) => parseAddress(item).email.toLowerCase()),
  );
  const matches: Address[] = [];
  for (const contact of contacts) {
    const email = contact.email.toLowerCase();
    if (seen.has(email)) continue;
    if (!email.includes(query) && !contact.name.toLowerCase().includes(query)) continue;
    seen.add(email);
    matches.push(contact);
    if (matches.length === 6) break;
  }
  return matches;
}
