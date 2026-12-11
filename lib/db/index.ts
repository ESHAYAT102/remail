import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

let pool: Pool | null = null;

const RETRYABLE_ERROR_CODES = new Set([
  "ETIMEDOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "57P01", // admin_shutdown
  "08P01", // protocol_violation
  "08006", // connection_failure
  "08001", // sqlclient_unable_to_establish_sqlconnection
]);

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryable(error: unknown) {
  const code = (error as { code?: string })?.code;
  return typeof code === "string" && RETRYABLE_ERROR_CODES.has(code);
}

function createPool() {
  const nextPool = new Pool({
    connectionString: process.env.DATABASE_URL,
    family: 4,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  } as any);

  const query = nextPool.query.bind(nextPool) as Function;
  (nextPool as any).query = async (...args: unknown[]) => {
    const maxAttempts = 4;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await query(...args as any);
      } catch (error) {
        if (attempt >= maxAttempts || !isRetryable(error)) {
          throw error;
        }
        await delay(Math.min(250 * attempt ** 2, 1500));
      }
    }
  };

  nextPool.on("error", (error) => {
    console.error("[db] idle client error", error);
  });

  return nextPool;
}

export function getDb() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not set");
  }
  if (!pool) {
    pool = createPool();
  }
  return drizzle(pool, { schema });
}
