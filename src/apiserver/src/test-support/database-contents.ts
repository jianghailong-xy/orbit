import type { Client } from 'pg';

/**
 * Every row of the database as text, by table, for comparing what two copies of one database hold after the same
 * statements. An instant is written `<t>`: the two ran at different ones. The number an open-list counter is made with
 * (open_list_bump, 0487) is written `<n>`: it is the next of a sequence, and which counter a delete makes first follows
 * the names of the keys' triggers, which hold an OID. Prisma's ledger and the census's write trap
 * (auth/tenant-isolation-fixtures.ts) are left out.
 */
export async function databaseContents(sql: Client): Promise<Record<string, string[]>> {
  const { rows: tables } = await sql.query<{ name: string }>(
    `SELECT relname AS name FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') AND NOT relispartition
        AND relname NOT IN ('_prisma_migrations', 'tenant_census_write') ORDER BY 1`);
  const { rows } = await sql.query<{ name: string; rows: string[] }>(tables.map(({ name }) =>
    `SELECT '${name}' AS name, array_agg(row ORDER BY row) AS rows
       FROM (SELECT regexp_replace(${name === 'open_list_epoch' ? "regexp_replace(t::text, '#\\d+,', '#<n>,')" : 't::text'}, '\\d{4}-\\d\\d-\\d\\d[ T]\\d\\d:\\d\\d:\\d\\d(\\.\\d+)?([+-]\\d\\d|Z)?', '<t>', 'g') AS row FROM "${name}" t) r
     HAVING count(*) > 0`).join(' UNION ALL '));
  return Object.fromEntries(rows.map((each) => [each.name, each.rows]));
}
