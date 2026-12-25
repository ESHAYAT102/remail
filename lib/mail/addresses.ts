import type { Address } from "./types";

const EMAIL =
  /^[^\s@<>(),;:\\"[\]]+@(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+[\p{L}\p{N}][\p{L}\p{N}-]*[\p{L}\p{N}]$/u;

export function isValidEmail(value: string) {
  const local = value.slice(0, value.lastIndexOf("@"));
  return (
    value.length <= 254 &&
    !/[\p{Cc}\p{Cf}]/u.test(value) &&
    local.length <= 64 &&
    !local.startsWith(".") &&
    !local.endsWith(".") &&
    !local.includes("..") &&
    EMAIL.test(value)
  );
}

function scan(value: string, honorQuotes: boolean) {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  let bracketed = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (quoted && character === "\\" && index + 1 < value.length) {
      current += character + value[index + 1];
      index += 1;
      continue;
    }
    if (honorQuotes && character === '"' && !bracketed) quoted = !quoted;
    if (!quoted && character === "<") bracketed = true;
    if (!quoted && /[,;\r\n]/.test(character)) {
      parts.push(current);
      current = "";
      bracketed = false;
      continue;
    }
    current += character;
    if (!quoted && bracketed && character === ">") {
      // "Ann <a@x.com> Bob <b@x.com>" is two people without a separator.
      parts.push(current);
      current = "";
      bracketed = false;
    }
  }
  parts.push(current);
  return { parts, openQuote: quoted };
}

/** True while a quoted name is still being typed, so a comma is part of it. */
export function hasOpenQuote(value: string) {
  return scan(value, true).openQuote;
}

/**
 * Splits a recipient list into one string per person. Commas and semicolons
 * inside a quoted name belong to the name.
 */
export function splitAddresses(value?: string | null): string[] {
  if (!value) return [];
  const quoted = scan(value, true);
  // A stray quote must not swallow everyone after it.
  const { parts } = quoted.openQuote ? scan(value, false) : quoted;
  return parts.flatMap((part) => {
    const item = part.trim();
    if (!item) return [];
    // A bare address preceding a display name must never become part of that
    // name and disappear from the delivery list.
    const parts: string[] = [];
    let rest = item;
    while (rest) {
      const first = rest.match(/^(\S+)\s+/);
      if (!first || !isValidEmail(first[1])) break;
      parts.push(first[1]);
      rest = rest.slice(first[0].length);
    }
    return [...parts, rest];
  });
}

/** Reads `ann@example.com`, `Ann Lee <ann@example.com>` or `"Lee, Ann" <…>`. */
export function parseAddress(value: string): Address {
  const item = value.trim();
  const match = item.match(/^([\s\S]*)<([^<>]*)>$/);
  if (!match) return { name: "", email: item };
  const label = match[1].trim();
  const quoted = /^"(?:[^"\\]|\\.)*"$/.test(label);
  if (!quoted && /[<>"@]/.test(label)) return { name: "", email: item };
  const name = quoted
    ? label.slice(1, -1).replace(/\\(.)/g, "$1")
    : label;
  return { name: name.trim(), email: match[2].trim() };
}

export function parseAddressList(value?: string | null): Address[] {
  return splitAddresses(value).map(parseAddress);
}

/** The entries of a recipient list that cannot receive mail. */
export function invalidAddresses(value?: string | null): string[] {
  return splitAddresses(value).filter(
    (item) => !isValidEmail(parseAddress(item).email),
  );
}

/** The first problem with the recipients, worded for the person sending. */
export function recipientError(input: {
  to: string;
  cc?: string;
  bcc?: string;
}): { field: "to" | "cc" | "bcc"; message: string } | null {
  for (const field of ["to", "cc", "bcc"] as const) {
    const [invalid] = invalidAddresses(input[field]);
    if (invalid) {
      return {
        field,
        message: `Check “${invalid}”. Use an address like name@example.com.`,
      };
    }
  }
  return splitAddresses(input.to).length === 0
    ? { field: "to", message: "Add a recipient." }
    : null;
}

/** Joins recipients without repeating an address that is already listed. */
export function joinAddresses(items: readonly string[]) {
  const seen = new Set<string>();
  return items
    .filter((item) => {
      const key = parseAddress(item).email.toLowerCase();
      if (!isValidEmail(key)) return Boolean(item.trim());
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .join(", ");
}

/**
 * Separates finished recipients from the text still being typed. `finish`
 * takes the remaining text too, as when the field loses focus.
 */
export function takeAddresses(raw: string, finish = false) {
  if (finish) return { committed: splitAddresses(raw), rest: "" };
  if (!/[,;\r\n]/.test(raw) || hasOpenQuote(raw)) {
    return { committed: [], rest: raw };
  }
  const { parts } = scan(raw, true);
  const rest = parts.at(-1) ?? "";
  return {
    committed: splitAddresses(raw.slice(0, raw.length - rest.length)),
    rest: rest.trimStart(),
  };
}
