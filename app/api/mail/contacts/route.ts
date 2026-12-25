import { listUserDomains } from "@/lib/data/accounts";
import { getDb } from "@/lib/db";
import { isDemoMode } from "@/lib/env";
import { HOSTED_MAIL_ACCOUNT_ID } from "@/lib/mail/accounts";
import { collectContacts, demoContactHistory } from "@/lib/mail/contacts";
import { getMailProvider } from "@/lib/mail/get-provider";
import { ownAddressList } from "@/lib/mail/identity";
import type { Address } from "@/lib/mail/types";
import { contactsQuery } from "@/lib/resend/contacts-query";
import { getSessionUser } from "@/lib/session";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) return Response.json({ error: "Unauthorized" }, { status: 401, headers });
  const account = new URL(request.url).searchParams.get("account") ?? HOSTED_MAIL_ACCOUNT_ID;
  if (account !== HOSTED_MAIL_ACCOUNT_ID) {
    return Response.json({ error: "Invalid account" }, { status: 400, headers });
  }

  const [provider, domains] = await Promise.all([
    getMailProvider(user, account),
    listUserDomains(user),
  ]);
  const own = ownAddressList(user.email, provider.account.email, ...domains.map((d) => d.mailbox));
  const history = isDemoMode()
    ? await demoContactHistory(provider, own)
    : (await getDb().execute<Address>(contactsQuery(user.id))).rows;
  const contacts = collectContacts(history, own, domains.map((d) => d.name));
  return Response.json({ contacts }, { headers });
}
