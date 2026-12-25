import type { Metadata } from "next";
import { ConnectionSettings } from "@/components/settings/connection-settings";
import { loadDomains, requireSessionUser } from "@/lib/mail/server";

export const metadata: Metadata = { title: "Connection settings" };

export default async function Page() {
  const [user, domains] = await Promise.all([requireSessionUser(), loadDomains()]);
  return <ConnectionSettings key={user.id} domains={domains} />;
}
