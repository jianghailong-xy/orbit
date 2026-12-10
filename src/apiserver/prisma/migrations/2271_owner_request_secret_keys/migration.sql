-- 2271 — A SECRET owner request can ask for several keys (an access key ID and its secret) on one card
-- (board docs/mocks/owner-request-multi-secret).
--
-- `owner_request_secret` held one grant per request (`owner_request_secret_request_key`, 0506). It now holds one per
-- key of the request: `key_index` is the key's index in `secret_spec.keys`, 0 for every grant that exists today, all
-- of which belong to single-key requests. The unique key moves from (request_id) to (request_id, key_index); the new
-- one is added before the old one is dropped, so no moment admits two grants for one key.
--
-- `acked_at` records the runner's acknowledgement. A grant of a request asking for several keys stays
-- PENDING_DELIVERY with it set until every key of the request is acknowledged; then all of them become ACTIVE in one
-- transaction, so a failed delivery of any key delivers none. A single-key grant becomes ACTIVE at its own
-- acknowledgement, as before; existing rows keep NULL.
--
-- No function, trigger or type is created, replaced or dropped. No row is written.

ALTER TABLE "owner_request_secret"
  ADD COLUMN IF NOT EXISTS "key_index" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "acked_at" TIMESTAMPTZ(3);

CREATE UNIQUE INDEX IF NOT EXISTS "owner_request_secret_request_key_index_key"
  ON "owner_request_secret" ("request_id", "key_index");

ALTER TABLE "owner_request_secret" DROP CONSTRAINT IF EXISTS "owner_request_secret_request_key";
