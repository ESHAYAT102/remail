/** "---------- Forwarded message ---------" in any language, or Apple's line. */
const FORWARD_MARKER = /(?<!-)-{5,}[^-\n]{2,60}-{5,}|Begin forwarded message:/i;
const ATTRIBUTION = /^On\b[^]{1,400}\bwrote:$/i;
/** "wrote:", or a localized line that ends an address or a time with a colon. */
const ATTRIBUTION_END =
  /(?:\bwrote|[\w.+-]+@[\w.-]+(?:>|&gt;|\))?|\d{1,2}[:.]\d{2})[^\n:]{0,80}:\s*$/i;

function isQuoted(line: string) {
  return line.trimStart().startsWith(">");
}

/**
 * Remove the trailing quote that mail clients append beneath a reply. When the
 * sender wrote beneath or between the quoted lines, forwarded the message, or
 * wrote nothing else, the original is returned: showing a quote twice is better
 * than hiding mail.
 */
export function stripPlainTextReplyHistory(value?: string | null) {
  if (!value) return value ?? undefined;
  const lines = value.replace(/\r\n?/g, "\n").split("\n");
  const original = lines.join("\n").trimEnd();
  const quote = lines.findIndex(isQuoted);
  if (quote < 0) return original;
  if (lines.slice(quote).some((line) => line.trim() !== "" && !isQuoted(line))) {
    return original;
  }
  const firstQuoted = lines[quote].replace(/^[\s>]+/, "");
  if (
    FORWARD_MARKER.test(firstQuoted) ||
    lines.slice(0, quote).some((line) => FORWARD_MARKER.test(line))
  ) {
    return original;
  }

  let start = quote;
  let last = quote - 1;
  while (last >= 0 && lines[last].trim() === "") last -= 1;
  // Clients wrap a long "On … wrote:" line, so it can span a few lines.
  for (let count = 1; count <= 3 && last - count + 1 >= 0; count += 1) {
    const candidate = lines.slice(last - count + 1, last + 1).join(" ").trim();
    if (ATTRIBUTION.test(candidate)) {
      start = last - count + 1;
      break;
    }
  }
  const kept = lines.slice(0, start).join("\n").trimEnd();
  return kept.trim() ? kept : original;
}

type Token = {
  start: number;
  end: number;
  /** Lowercase tag name, or an empty string for text. */
  tag: string;
  closing: boolean;
  source: string;
};

/** Splits HTML into tags and text in one pass, however malformed it is. */
function tokenize(html: string) {
  const tokens: Token[] = [];
  const text = (start: number, end: number) => {
    if (end > start) {
      tokens.push({ start, end, tag: "", closing: false, source: html.slice(start, end) });
    }
  };
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf("<", index);
    if (open < 0) break;
    text(index, open);
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      index = end < 0 ? html.length : end + 3;
      continue;
    }
    if (!/[a-z/!?]/i.test(html[open + 1] ?? "")) {
      text(open, open + 1);
      index = open + 1;
      continue;
    }
    const close = html.indexOf(">", open);
    if (close < 0) {
      index = open;
      break;
    }
    const source = html.slice(open, close + 1);
    const tag = source.match(/^<\/?([a-z][\w:-]*)/i)?.[1].toLowerCase() ?? "!";
    const closing = source[1] === "/";
    tokens.push({ start: open, end: close + 1, tag, closing, source });
    index = close + 1;
    if (!closing && /^(?:style|script|title)$/.test(tag)) {
      const end = new RegExp(`</${tag}`, "gi");
      end.lastIndex = index;
      index = end.exec(html)?.index ?? html.length;
    }
  }
  text(index, html.length);
  return tokens;
}

function readable(source: string) {
  return source
    .replace(/&(?:nbsp|#160|#xa0);/gi, " ")
    .replace(/&(?:zwnj|zwj|shy|#8203|#x200b|#8204|#x200c|#847|#x34f);/gi, "")
    .replace(/[\u200b-\u200d\u2060\ufeff\u034f\u00ad]/g, "");
}

function isVisible(token: Token) {
  return token.tag ? token.tag === "img" : readable(token.source).trim() !== "";
}

function visibleText(tokens: Token[]) {
  return tokens
    .map((token) => (token.tag ? " " : readable(token.source)))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

/** Index of the tag closing the element at `start`, or -1 when it never closes. */
function closingIndex(tokens: Token[], start: number) {
  const { tag } = tokens[start];
  let depth = 0;
  for (let index = start; index < tokens.length; index += 1) {
    if (tokens[index].tag !== tag) continue;
    depth += tokens[index].closing ? -1 : 1;
    if (depth === 0) return index;
  }
  return -1;
}

const GMAIL_QUOTE = /\bclass\s*=\s*["'][^"']*\bgmail_quote/i;
const CITED = /\btype\s*=\s*["']?cite\b|\bclass\s*=\s*["'][^"']*\b\w+_quote/i;

function isGmailQuote(token: Token) {
  return token.tag === "div" && !token.closing && GMAIL_QUOTE.test(token.source);
}

function isCitedQuote(token: Token) {
  return token.tag === "blockquote" && !token.closing && CITED.test(token.source);
}

/** Index of the first element that holds reply history, or -1. */
function historyIndex(tokens: Token[]) {
  const gmail = tokens.findIndex(isGmailQuote);
  if (gmail >= 0) return gmail;
  // An ordinary blockquote is the sender's own quotation, unless a line such as
  // "On … wrote:" introduces it.
  let recent = "";
  for (const [index, token] of tokens.entries()) {
    if (!token.tag) recent = `${recent}${readable(token.source)}`.slice(-200);
    else if (isCitedQuote(token)) return index;
    else if (token.tag === "blockquote" && !token.closing && ATTRIBUTION_END.test(recent)) return index;
  }
  return -1;
}

/** Three or more bold "From:"-style labels, in any language. */
function hasHeaderBlock(html: string) {
  return (html.match(/<b>\s*[^<>]{1,40}:\s*(?:&nbsp;)?\s*<\/b>/gi)?.length ?? 0) >= 3;
}

function isForward(html: string, before: Token[], quote: Token[]) {
  if (before.some((token) => /\bid\s*=\s*["']?divRplyFwdMsg/i.test(token.source))) return true;
  const beforeText = visibleText(before);
  if (FORWARD_MARKER.test(beforeText)) return true;
  const quoteText = visibleText(quote.slice(0, 200)).slice(0, 300);
  if (quoteText.search(FORWARD_MARKER) === 0) return true;
  return (
    hasHeaderBlock(html.slice(0, quote[0].start)) ||
    hasHeaderBlock(html.slice(quote[0].start, quote[0].start + 3000))
  );
}

/** Gmail keeps answers typed between quotes inside its own quote element. */
function hasInlineAnswers(quote: Token[]) {
  let depth = 0;
  let quoted = false;
  for (const token of quote) {
    if (token.tag === "blockquote") {
      depth += token.closing ? -1 : 1;
      quoted = true;
    } else if (quoted && depth <= 0 && isVisible(token)) {
      return true;
    }
  }
  return false;
}

/**
 * Remove the reply history that mail clients append to HTML. It is removed only
 * when it is marked as history, ends the message, is not a forward, and leaves
 * something the sender wrote. Anything uncertain is shown in full.
 */
export function stripHtmlReplyHistory(value?: string | null) {
  if (!value) return value ?? undefined;
  const original = value.trimEnd();
  const tokens = tokenize(value);
  const start = historyIndex(tokens);
  if (start < 0) return original;

  const end = closingIndex(tokens, start);
  if (end < 0) return original;
  const quote = tokens.slice(start, end + 1);
  if (tokens[start].tag === "div" && hasInlineAnswers(quote)) return original;

  // Some clients split one quote across several sibling elements.
  for (let index = end + 1; index < tokens.length; index += 1) {
    if (isGmailQuote(tokens[index]) || isCitedQuote(tokens[index])) {
      index = closingIndex(tokens, index);
      if (index < 0) return original;
    } else if (isVisible(tokens[index])) {
      return original;
    }
  }

  const before = tokens.slice(0, start);
  const beforeText = visibleText(before);
  const wroteSomething =
    before.some((token) => token.tag && isVisible(token)) ||
    (beforeText !== "" && !ATTRIBUTION.test(beforeText));
  if (!wroteSomething || isForward(value, before, quote)) return original;
  return value.slice(0, tokens[start].start).trimEnd();
}

/** A readable plain-text version of an HTML-only message. */
export function htmlToPlainText(html: string) {
  return tokenize(html)
    .map((token) => {
      if (!token.tag) return token.source.replace(/\s+/g, " ");
      if (token.tag === "br") return "\n";
      return token.closing && /^(?:p|div|tr|li|h[1-6]|blockquote|table)$/.test(token.tag) ? "\n" : "";
    })
    .join("")
    .replace(/&(nbsp|lt|gt|quot|#39|amp);/g, (_match, name: string) =>
      ({ nbsp: " ", lt: "<", gt: ">", quot: '"', "#39": "'", amp: "&" })[name] ?? "",
    )
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
