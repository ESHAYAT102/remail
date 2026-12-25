import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";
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

// Errors from `pg` for a connection that was lost or never made. None has a code.
const CONNECTION_LOST =
  /^(?:Connection terminated|timeout exceeded when trying to connect|Client was closed|Client has encountered a connection error)/;

function isConnectionFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (
    isRetryable(error) ||
    CONNECTION_LOST.test(error.message) ||
    isConnectionFailure(error.cause)
  );
}

/**
 * Transactions check out their own connection, so the pool's query retry does
 * not cover them. A lost connection can hide a successful commit: only use this
 * for work that has the same result when it runs twice.
 */
export async function retryTransaction<T>(run: () => Promise<T>): Promise<T> {
  const maxAttempts = 3;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= maxAttempts || !isConnectionFailure(error)) throw error;
      await delay(250 * attempt ** 2);
    }
  }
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
  } as PoolConfig);

  const query = nextPool.query.bind(nextPool) as (...args: unknown[]) => Promise<unknown>;
  (nextPool as unknown as { query: typeof query }).query = async (...args) => {
    const maxAttempts = 4;
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await query(...args);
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
