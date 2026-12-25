// Runs the real webhook and sync routes, ingestion and provider code against an
// in-memory Postgres and the installed Resend SDK. Stub session, network and pool.
import { createHmac, createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

const root = new URL("../../", import.meta.url);
process.env.DEMO_MODE = "false";

const dbStub = `data:text/javascript,${encodeURIComponent(
  `export * from ${JSON.stringify(new URL("lib/db/index.ts", root).href)};
   export const getDb = () => globalThis.__testMailDb;`,
)}`;

function sourceFile(url) {
  for (const suffix of ["", ".ts", ".tsx", "/index.ts"]) {
    const file = fileURLToPath(url) + suffix;
    if (existsSync(file) && statSync(file).isFile()) return pathToFileURL(file).href;
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: "data:text/javascript,", shortCircuit: true };
    if (specifier === "@/lib/db") return { url: dbStub, shortCircuit: true };
    if (specifier === "@/lib/session") {
      return {
        url: "data:text/javascript,export const getSessionUser = async () => globalThis.__testMailUser",
        shortCircuit: true,
      };
    }
    if (specifier === "next/server") return nextResolve("next/server.js", context);
    const url = specifier.startsWith("@/")
      ? sourceFile(new URL(specifier.slice(2), root))
      : specifier.startsWith(".") && context.parentURL?.startsWith("file:") && !context.parentURL.includes("/node_modules/")
        ? sourceFile(new URL(specifier, context.parentURL))
        : null;
    return nextResolve(url ?? specifier, context);
  },
});

const schema = await import("../db/schema.ts");
const { ingestReceivedEmail } = await import("./inbound.ts");
const { createResendProvider } = await import("./provider.ts");
const { POST } = await import("../../app/api/webhooks/resend/route.ts");
const { POST: sync } = await import("../../app/api/mail/sync/route.ts");
const { POST: send } = await import("../../app/api/mail/send/route.ts");
const { POST: draft } = await import("../../app/api/mail/drafts/route.ts");
const { POST: upload } = await import("../../app/api/mail/attachment-uploads/route.ts");
const { POST: settings } = await import("../../app/api/settings/resend/route.ts");

/** Starting Postgres is slow, so tests share one and clear it instead. */
let opening;
async function openDatabase() {
  const pg = new PGlite();
  const migrations = new URL("lib/db/migrations/", root);
  for (const file of readdirSync(migrations).filter((name) => name.endsWith(".sql")).sort()) {
    await pg.exec(readFileSync(new URL(file, migrations), "utf8"));
  }
  return { pg, query: pg.query.bind(pg) };
}

export async function closeDatabase() {
  await (await opening)?.pg.close();
  opening = undefined;
}

export async function createMailFixture() {
  opening ??= openDatabase();
  const { pg, query } = await opening;
  await pg.exec(`truncate "user" cascade`);
  // A lost response makes the pool run a query that already succeeded again.
  let repeated = null;
  pg.query = async (text, ...args) => {
    if (repeated?.test(text)) await query(text, ...args);
    return query(text, ...args);
  };
  const db = drizzle(pg, { schema });
  globalThis.__testMailDb = db;

  const received = new Map();
  const sent = new Map();
  const keys = new Map();
  const requests = [];
  const fixture = {
    db,
    requests,
    received,
    sent,
    repeatQueries(pattern) { repeated = pattern; },
    /** Runs before each API response; may return a Response to replace it. */
    intercept: null,
    afterAccepted: null,
    /** Emails actually accepted for delivery, as opposed to requests made. */
    get deliveries() { return sent.size; },
    rows: async (query, params) => (await pg.query(query, params)).rows,
    messages: () => fixture.rows(`select * from hosted_messages order by received_at, created_at`),
    async addUser(id, domainNames, secret = `whsec_${Buffer.from(`secret-${id}`).toString("base64")}`) {
      await pg.query(`insert into "user"(id,name,email) values($1,$2,$3)`, [id, id, `${id}@login.test`]);
      await pg.query(`insert into resend_credentials(user_id,api_key,webhook_secret) values($1,$2,$3)`, [id, `re_${id}`, secret]);
      for (const name of domainNames) {
        await pg.query(`insert into domains(id,user_id,name) values($1,$2,$3)`, [`domain-${name}`, id, name]);
      }
      return createResendProvider(
        { id, name: id, email: `${id}@login.test` },
        { id: "hosted", email: `me@${domainNames[0]}`, displayName: id },
      );
    },
    receive(id, email = {}) {
      const { files = [], ...rest } = email;
      const value = {
        object: "email", id, message_id: `<${id}@sender.test>`, headers: {}, from: "bob@x.test",
        to: ["me@a.test"], cc: [], bcc: [], reply_to: [], received_for: [], subject: "Hello",
        text: "Body", html: null, created_at: new Date().toISOString(),
        attachments: files.map((file) => ({ id: file.id })), ...rest,
      };
      received.set(id, { value, files });
      return {
        email_id: id, message_id: value.message_id, from: value.from, to: value.to, cc: value.cc,
        bcc: value.bcc, received_for: value.received_for, subject: value.subject,
      };
    },
    ingest: (data, userId = "alice") => ingestReceivedEmail(data, userId),
    composeRequest(handler, body, userId = "alice", options = {}) {
      globalThis.__testMailUser = { id: userId, name: userId, email: `${userId}@login.test` };
      const params = new URLSearchParams({ account: "hosted", ...options.params });
      const path = { send: "mail/send", draft: "mail/drafts", upload: "mail/attachment-uploads", settings: "settings/resend" }[handler];
      return { send, draft, upload, settings }[handler](new Request(`https://mail.test/api/${path}?${params}`, {
        method: "POST",
        headers: options.headers ?? (body instanceof FormData ? undefined : { "content-type": "application/json" }),
        body: body instanceof FormData || body instanceof Uint8Array ? body : JSON.stringify(body),
      }));
    },
    sync(body = {}, userId = "alice") {
      globalThis.__testMailUser = userId ? { id: userId } : null;
      return sync(new Request("https://mail.test/api/mail/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }));
    },
    webhook(data, secret, type = "email.received") {
      const payload = JSON.stringify({ type, created_at: new Date().toISOString(), data });
      const id = "msg_test";
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
        .update(`${id}.${timestamp}.${payload}`)
        .digest("base64");
      return POST(new Request("https://mail.test/api/webhooks/resend", {
        method: "POST",
        body: payload,
        headers: { "svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${signature}` },
      }));
    },
    close() {
      delete globalThis.__testMailUser;
      globalThis.fetch = realFetch;
      pg.query = query;
    },
  };

  const realFetch = globalThis.fetch;
  const json = (value, status = 200) => Response.json(value, { status });
  const failure = (status, name) => json({ statusCode: status, name, message: name }, status);
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const request = { method: init.method ?? "GET", url, body: init.body, headers: new Headers(init.headers) };
    requests.push(request);
    const replaced = await fixture.intercept?.(request);
    if (replaced) return replaced;
    if (url.host === "files.test") return new Response(`bytes of ${url.pathname.slice(1)}`);
    if (url.host !== "api.resend.com") throw new Error(`Unexpected request to ${url.host}`);

    if (request.method === "POST" && url.pathname === "/emails") {
      // https://resend.com/docs/dashboard/emails/idempotency-keys
      const key = request.headers.get("idempotency-key");
      const hash = createHash("sha256").update(String(init.body)).digest("hex");
      const previous = key && keys.get(key);
      if (previous) return previous.hash === hash ? json({ id: previous.id }) : failure(409, "invalid_idempotent_request");
      const id = `sent-${sent.size + 1}`;
      sent.set(id, { ...JSON.parse(init.body), message_id: `<${id}@resend.test>` });
      if (key) keys.set(key, { hash, id });
      return fixture.afterAccepted?.(request) ?? json({ id });
    }
    if (url.pathname === "/emails/receiving") {
      const limit = Number(url.searchParams.get("limit") ?? 20);
      if (limit < 1 || limit > 100) return failure(422, "validation_error");
      const after = url.searchParams.get("after");
      const emails = [...received.values()].reverse().map(({ value }) => value)
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
      const from = after ? emails.findIndex((item) => item.id === after) + 1 : 0;
      if (after && !from) return failure(422, "validation_error");
      return json({
        object: "list",
        has_more: from + limit < emails.length,
        data: emails.slice(from, from + limit).map((item) => {
          const metadata = { ...item };
          for (const key of ["object", "html", "text", "headers", "raw"]) delete metadata[key];
          return metadata;
        }),
      });
    }
    const list = url.pathname.match(/^\/emails\/receiving\/([^/]+)\/attachments$/);
    if (list) {
      const files = received.get(list[1]).files;
      const limit = Number(url.searchParams.get("limit") ?? 20);
      if (limit < 1 || limit > 100) return failure(422, "validation_error");
      const after = url.searchParams.get("after");
      const from = after ? files.findIndex((file) => file.id === after) + 1 : 0;
      return json({
        object: "list",
        has_more: from + limit < files.length,
        data: files.slice(from, from + limit).map((file) => ({
          filename: `${file.id}.txt`, content_type: "text/plain", content_disposition: "attachment",
          content_id: null, size: 1, download_url: `https://files.test/${file.id}`, ...file,
        })),
      });
    }
    const inbound = url.pathname.match(/^\/emails\/receiving\/([^/]+)$/);
    if (inbound) return json(received.get(inbound[1]).value);
    const outbound = url.pathname.match(/^\/emails\/([^/]+)$/);
    if (outbound && sent.has(outbound[1])) return json({ object: "email", id: outbound[1], ...sent.get(outbound[1]) });
    return failure(404, "not_found");
  };
  return fixture;
}
