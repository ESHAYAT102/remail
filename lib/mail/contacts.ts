import { isValidEmail, parseAddress } from "./addresses.ts";
import { isOnOwnDomain, isOwnAddress } from "./identity.ts";
import type { MailProvider } from "./provider";
import type { Address } from "./types";

/** Preserve first-seen rank, filling missing names from later occurrences. */
export function collectContacts(
  history: readonly Address[],
  ownEmails: readonly string[],
  ownDomains: readonly string[],
): Address[] {
  const contacts = new Map<string, Address>();
  for (const address of history) {
    // Older sent mail stored the entire formatted recipient in `email`.
    if (typeof address?.email !== "string") continue;
    const { email, name: legacyName } = parseAddress(address.email);
    if (
      !isValidEmail(email) || /[\p{Cc}\p{Cf}]/u.test(email) ||
      isOwnAddress(email, ownEmails) || isOnOwnDomain(email, ownDomains)
    ) continue;
    const key = email.toLowerCase();
    const existing = contacts.get(key);
    if (existing?.name) continue;
    const name = (address.name || legacyName)
      .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, 160);
    // A display name that looks like another address could obscure the destination.
    const label = name.includes("@") ? "" : name;
    if (existing) existing.name = label;
    else if (contacts.size < 300) contacts.set(key, { name: label, email });
  }
  return [...contacts.values()];
}

/** Only the in-memory demo provider needs thread details to expose recipients. */
export async function demoContactHistory(provider: MailProvider, ownEmails: string[]) {
  const folders = ["sent", "inbox", "archived"] as const;
  const pages = await Promise.all(
    folders.map((folder) => provider.listThreads(folder, { limit: 50 })),
  );
  const threads = pages.flatMap((page) => page.threads)
    .filter((thread) => !thread.draftId && folders.some((id) => id === thread.folder))
    .sort((a, b) => b.date.localeCompare(a.date));
  const details = await Promise.all(
    threads
      .filter((thread) => thread.folder === "sent" || thread.messageCount > 1 ||
        isOwnAddress(thread.from.email, ownEmails))
      .map((thread) => provider.getThread(thread.id)),
  );
  const recipients = details
    .flatMap((thread) => thread && !thread.draftId && folders.some((id) => id === thread.folder)
      ? thread.messages : [])
    .filter((message) => message.sentByUser ?? isOwnAddress(message.from.email, ownEmails))
    .sort((a, b) => b.date.localeCompare(a.date))
    .flatMap((message) => [...message.to, ...(message.cc ?? []), ...(message.bcc ?? [])]);
  return [...recipients, ...threads.map((thread) => thread.from)];
}
