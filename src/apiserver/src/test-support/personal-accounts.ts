import assert from 'node:assert/strict';
import type { Client } from 'pg';

/**
 * Every user has exactly one PERSONAL account, its id the user's id, and that user is its one member, as OWNER; no
 * PERSONAL account is without its user (docs/team-design.md §3, migration 2342).
 */
export async function assertOnePersonalAccountPerUser(sql: Client, after: string): Promise<void> {
  const { rows } = await sql.query(
    `SELECT u.id AS user_id, a.id AS account_id, a.kind, m.members
       FROM "user" u
       FULL JOIN (SELECT * FROM account WHERE kind = 'PERSONAL') a ON a.id = u.id
       LEFT JOIN LATERAL (
         SELECT json_agg(json_build_array(user_id, role, removed_at)) AS members FROM account_member WHERE account_id = a.id
       ) m ON true
      WHERE u.id IS NULL OR a.id IS NULL OR a.name IS DISTINCT FROM u.name
         OR m.members::jsonb IS DISTINCT FROM jsonb_build_array(jsonb_build_array(u.id, 'OWNER', NULL))`,
  );
  assert.deepEqual(rows, [], `after ${after}, every user has one PERSONAL account with the user's id, and is its OWNER`);
}
