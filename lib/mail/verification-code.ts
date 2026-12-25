const AUTH = String.raw`(?:verification|security|confirmation|log[ -]?in|sign[ -]?in|one[ -]?time|authentication|two[ -]factor|2fa|mfa)`;
const LABEL = String.raw`(?:${AUTH}\s+(?:code|passcode|pin|password)|otp|passcode)`;
const CODE = String.raw`(\d{3}[- ]\d{3}|\d{4,10}|[a-z0-9]{5,10})(?![\w@%/-]|[.,:]\d|\s+\d)`;
const SEPARATOR = String.raw`(?:\s+is)?(?:\s*:\s*|\s+)`;
const AUTH_SUBJECT = new RegExp(
  String.raw`\b(?:${AUTH}|otp|passcode|verify (?:your )?(?:email|account|identity)|confirm your email)\b`,
  "i",
);

const PATTERNS = [
  // "Use 712533 to log into Instagram"
  new RegExp(String.raw`\buse (?:code )?${CODE}(?= to (?:(?:log|sign) ?in(?:to)?|verify|confirm (?:your )?(?:email|identity|account))\b)`, "gi"),
  // "557356 is your X verification code"
  new RegExp(String.raw`(?<![\w#$.,/@=-])${CODE}(?= is your\b[^.\n]{0,60}\b${LABEL}\b)`, "gi"),
  new RegExp(String.raw`\b${LABEL}${SEPARATOR}${CODE}`, "gi"),
];
// A generic label is credible only with a sign-in subject and no qualifier
// such as "discount", "order", "postal" or "error" in front of it.
const GENERIC = new RegExp(String.raw`^[ \t]*(?:your )?(?:code|pin)${SEPARATOR}${CODE}`, "gim");

/** Finds a sign-in or verification code, or null when there is any real doubt. */
export function findVerificationCode(
  subject: string,
  text: string | undefined,
): string | null {
  const body = (text ?? "").slice(0, 4000).split(/^(?:>|On .+ wrote:)/im, 1)[0];
  const patterns = AUTH_SUBJECT.test(subject) ? [...PATTERNS, GENERIC] : PATTERNS;
  let found: string | null = null;
  for (const source of [subject, body]) {
    for (const pattern of patterns) {
      for (const match of source.matchAll(pattern)) {
        const code = match[1].replace(/[- ]/g, "");
        if (!/\d/.test(code) || /[a-z]/.test(code)) continue;
        if (found && code !== found) return null;
        found = code;
      }
    }
  }
  return found;
}
