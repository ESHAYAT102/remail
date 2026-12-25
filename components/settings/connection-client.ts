import { isValidEmail } from "../../lib/mail/addresses.ts";
import { isValidSenderAlias, normalizeSenderAlias } from "../../lib/mail/sender-aliases.ts";
import type { DomainSetup } from "@/lib/mail/types";

type Result =
  | { error: string; field?: string }
  | { domain: DomainSetup }
  | { connected: true };

async function post(
  path: string,
  body: Record<string, string>,
  fallback: string,
): Promise<Result> {
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(45_000),
    });
    if (response.status === 401) return { error: "Sign in again to continue." };
    const result = await response.json();
    // Domain errors can come directly from the provider. Never echo them.
    if (!response.ok) {
      if (result?.error === "This domain is already connected to another Remail account.") {
        return { field: "name", error: "This domain belongs to another account. Use a different domain." };
      }
      if (result?.error === "Connect Resend before managing email.") {
        return { error: "Save your Resend credentials first, then add the domain." };
      }
      if (result?.error === "Resend rejected this API key.") {
        return { field: "apiKey", error: "Use a Resend API key with full access." };
      }
      return { error: fallback };
    }
    if (path === "/api/settings/resend") {
      return result?.connected === true ? { connected: true } : { error: fallback };
    }
    const domain = result?.domain;
    if (domain?.id && domain.name && Array.isArray(domain.records) && Array.isArray(domain.checks)) {
      return { domain };
    }
    return { error: fallback };
  } catch {
    return { error: "Check your network connection and try again." };
  }
}

export async function addDomain(form: FormData, domains: DomainSetup[]): Promise<Result> {
  const name = String(form.get("name") ?? "").trim().toLowerCase().replace(/\.$/, "");
  const mailbox = normalizeSenderAlias(String(form.get("mailbox") ?? ""));
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(name)) {
    return { field: "name", error: "Enter a domain like example.com." };
  }
  // Adding an existing domain would overwrite its saved mailbox.
  if (domains.some((domain) => domain.name.toLowerCase() === name)) {
    return { field: "name", error: "This domain is already listed. Use Recheck DNS to update it." };
  }
  if (!isValidSenderAlias(mailbox) || !isValidEmail(`${mailbox}@${name}`)) {
    return { field: "mailbox", error: "Enter the part before @, such as hello." };
  }
  return post("/api/domains", { name, mailbox }, "Check the domain and your Resend access, then try again.");
}

export function recheckDomain(id: string) {
  return post(`/api/domains/${encodeURIComponent(id)}/verify`, {},
    "Unable to check DNS. Check your Resend connection and try again.");
}

export async function saveCredentials(form: FormData): Promise<Result> {
  const apiKey = String(form.get("apiKey") ?? "").trim();
  const webhookSecret = String(form.get("webhookSecret") ?? "").trim();
  if (!/^re_\S+$/.test(apiKey)) {
    return { field: "apiKey", error: "Enter a Resend API key starting with re_." };
  }
  if (!/^whsec_\S+$/.test(webhookSecret)) {
    return { field: "webhookSecret", error: "Enter a signing secret starting with whsec_." };
  }
  return post("/api/settings/resend", { apiKey, webhookSecret },
    "Check both Resend credentials and try again.");
}
