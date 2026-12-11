import "server-only";

import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { resendCredentials } from "@/lib/db/schema";
import { decryptSecret, encryptSecret } from "@/lib/crypto/secret";

export async function saveUserResendCredentials(
  userId: string,
  apiKey: string,
  webhookSecret: string,
) {
  await getDb()
    .insert(resendCredentials)
    .values({
      userId,
      apiKey: encryptSecret(apiKey),
      webhookSecret: encryptSecret(webhookSecret),
    })
    .onConflictDoUpdate({
      target: resendCredentials.userId,
      set: {
        apiKey: encryptSecret(apiKey),
        webhookSecret: encryptSecret(webhookSecret),
        updatedAt: new Date(),
      },
    });
}

/**
 * Every stored credential pair, with `preferUserId` first. Rows that no longer
 * decrypt (for example after a secret rotation) are skipped so one stale row
 * cannot fail webhooks that belong to another account.
 */
export async function listResendCredentials(preferUserId?: string) {
  const rows = await getDb().select().from(resendCredentials);
  const ordered = [
    ...rows.filter((row) => row.userId === preferUserId),
    ...rows.filter((row) => row.userId !== preferUserId),
  ];
  return ordered.flatMap((row) => {
    try {
      return [
        {
          userId: row.userId,
          apiKey: decryptSecret(row.apiKey),
          webhookSecret: decryptSecret(row.webhookSecret),
        },
      ];
    } catch {
      return [];
    }
  });
}

export async function getUserResendCredentials(userId: string) {
  const [row] = await getDb()
    .select()
    .from(resendCredentials)
    .where(eq(resendCredentials.userId, userId));
  return row
    ? {
        apiKey: decryptSecret(row.apiKey),
        webhookSecret: decryptSecret(row.webhookSecret),
      }
    : null;
}
