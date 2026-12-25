import { sql } from "drizzle-orm";
import { parseSearchQuery } from "../mail/search-query.ts";
import type { MailViewId, ThreadListQuery } from "../mail/types";

// Keep bodies and attachment bytes in Postgres during mailbox refreshes. Only
// the requested page and scalar counts should cross the database connection.
//
// Sent lists every conversation with a message the user sent, wherever that
// conversation is now. `in:anywhere` searches all folders. Neither includes
// drafts, spam or trash, and both report the folder the conversation is in.
export function threadListQuery(
  userId: string,
  folder: MailViewId,
  query: ThreadListQuery = {},
) {
  const wanted = folder === "smart" ? "inbox" : folder;
  const search = parseSearchQuery(query.q);
  const spansFolders = search.anywhere || folder === "sent";
  const inScope = (alias: "m" | "owner") => {
    const table = sql.raw(alias);
    if (!spansFolders) return sql`${table}.folder = ${wanted}`;
    const listed = sql`${table}.folder not in ('drafts', 'spam', 'trash')`;
    return search.anywhere ? listed : sql`${table}.direction = 'outbound' and ${listed}`;
  };
  const conditions = [sql`m.user_id = ${userId}`, inScope("m")];
  const conversationId = wanted === "drafts" && !spansFolders ? sql`m.id` : sql`m.thread_id`;
  const attachmentOwner = wanted === "drafts" && !spansFolders
    ? sql`owner.id = matching.thread_id`
    : sql`owner.thread_id = matching.thread_id`;
  if (search.after) conditions.push(sql`m.received_at >= ${search.after}::timestamp`);
  if (search.before) conditions.push(sql`m.received_at < ${search.before}::timestamp`);
  if (folder === "smart" || query.unread || search.unread) {
    conditions.push(sql`m.unread = true`);
  }
  const sender = sql`lower(concat_ws(' ', m."from"->>'name', m."from"->>'email'))`;
  const recipients = sql`lower(concat_ws(' ', m."to"::text, m.cc::text))`;
  const subject = sql`lower(m.subject)`;
  for (const term of search.from) conditions.push(sql`strpos(${sender}, ${term}) > 0`);
  for (const term of search.to) conditions.push(sql`strpos(${recipients}, ${term}) > 0`);
  for (const term of search.subject) conditions.push(sql`strpos(${subject}, ${term}) > 0`);
  for (const term of search.terms) {
    conditions.push(sql`(strpos(${subject}, ${term}) > 0 or strpos(${sender}, ${term}) > 0
      or strpos(${recipients}, ${term}) > 0 or strpos(lower(coalesce(m.text, '')), ${term}) > 0)`);
  }
  const hasAttachment = query.hasAttachment || search.hasAttachment;
  const direction = query.order === "asc" ? sql`asc` : sql`desc`;
  const sort = query.sort === "from"
    ? sql`sender->>'email'`
    : query.sort === "subject"
      ? sql`coalesce(nullif(subject, ''), '(no subject)')`
      : sql`received_at`;
  // These rows are only part of a conversation, so count the whole of it.
  const messageCount = spansFolders
    ? sql`(select count(*) from hosted_messages c where c.user_id = ${userId}
        and c.thread_id = page.thread_id and c.folder <> 'drafts')`
    : sql`message_count`;
  const limit = Math.min(50, Math.max(1, query.limit ?? 30));
  const offset = Math.max(0, query.offset ?? 0);

  return sql`
    with matching as (
      select m.id, ${conversationId} as thread_id, m.folder, m.subject, m."from" as sender,
        m.received_at,
        row_number() over conversation as position,
        count(*) over (partition by ${conversationId}) as message_count,
        bool_or(m.unread) over (partition by ${conversationId}) as unread
      from hosted_messages m
      where ${sql.join(conditions, sql` and `)}
      window conversation as (partition by ${conversationId} order by m.received_at desc, m.id desc)
    ), threads as (
      select *, exists (
        select 1 from hosted_attachments a
        join hosted_messages owner on owner.id = a.message_id
        where owner.user_id = ${userId} and ${attachmentOwner}
          and ${inScope("owner")} and not a.inline
      ) as has_attachment
      from matching where position = 1
    ), filtered as (
      select * from threads ${hasAttachment ? sql`where has_attachment` : sql``}
    ), page as (
      select * from filtered order by ${sort} ${direction}, thread_id asc
      limit ${limit} offset ${offset}
    )
    select
      (select count(*)::int from filtered) as total,
      (select count(*)::int from filtered where unread) as unread,
      coalesce((select jsonb_agg(jsonb_build_object(
        'id', thread_id, 'draftId', case when folder = 'drafts' then id end,
        'folder', folder, 'subject', coalesce(nullif(subject, ''), '(no subject)'),
        'from', sender, 'date', to_char(received_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'snippet', (
          -- Text beneath a quote is not history, so never leave a snippet blank.
          select left(rtrim(regexp_replace(
            case when folder <> 'drafts' and body.reply ~ '[^[:space:]]' then body.reply else body.full_text end,
            ${'\\s+'}, ' ', 'g')), 180)
          from (
            select coalesce(b.text, '') as full_text, regexp_replace(coalesce(b.text, ''),
              ${'(^|[\r\n])[ \t]*(On [^\r\n]+wrote:[ \t]*([\r\n]|$)|>).*'}, '', 'is') as reply
            from hosted_messages b where b.id = page.id
          ) body
        ),
        'unread', unread, 'hasAttachment', has_attachment, 'messageCount', ${messageCount}
      ) order by ${sort} ${direction}, thread_id asc) from page), '[]'::jsonb) as threads
  `;
}

export function folderCountsQuery(userId: string) {
  return sql`select folder, count(distinct thread_id)::int as unread
    from hosted_messages where user_id = ${userId} and unread = true group by folder`;
}

export function collectionCountsQuery(userId: string) {
  return sql`select c.id, c.name, count(distinct m.thread_id)::int as total,
      count(distinct m.thread_id) filter (where m.unread)::int as unread
    from hosted_collections c
    left join hosted_messages m on m.user_id = c.user_id and m.folder = 'collection:' || c.id
    where c.user_id = ${userId} group by c.id, c.name order by c.name`;
}

export function threadAttachmentsQuery(userId: string, messageIds: string[]) {
  return sql`select a.id, a.message_id as "messageId", a.filename,
      a.mime_type as "mimeType", a.size, a.content_id as "contentId", a.inline,
      case when m.folder = 'drafts' then a.content else null end as content
    from hosted_attachments a join hosted_messages m on m.id = a.message_id
    where m.user_id = ${userId} and a.message_id in (${sql.join(messageIds.map((id) => sql`${id}`), sql`, `)})`;
}
