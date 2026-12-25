import { sql } from "drizzle-orm";

/** Separate windows keep a busy inbox from pushing sent mail out of history. */
export function contactsQuery(userId: string) {
  const visible = sql`user_id = ${userId} and folder not in ('spam', 'trash', 'drafts')`;
  return sql`
    with sent as (
      select id, received_at, "to", cc, bcc
      from hosted_messages where ${visible} and direction = 'outbound'
      order by received_at desc, id desc limit 250
    ), recipients as (
      select 0 as priority, id, received_at, person, position
      from sent cross join lateral
        jsonb_array_elements("to" || cc || bcc) with ordinality as r(person, position)
      order by received_at desc, id desc, position limit 1000
    ), senders as (
      select 1 as priority, id, received_at, "from" as person, 1 as position
      from hosted_messages where ${visible} and direction = 'inbound'
      order by received_at desc, id desc limit 250
    )
    select left(person->>'name', 160) as name, person->>'email' as email
    from (select * from recipients union all select * from senders) as recent
    where length(person->>'email') between 1 and 512
    order by priority, received_at desc, id desc, position
  `;
}
