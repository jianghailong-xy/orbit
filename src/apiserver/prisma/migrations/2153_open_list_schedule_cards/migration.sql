-- The Open list's version (sessions/open-list-version.ts) learns one more source.
--
-- A session row now counts the schedule cards it raised and the owner has not pressed
-- (`schedule_change_request`, PENDING, asked by a conversation) in `pendingApprovals`
-- (projects/owner-decision-signal.ts, SCHEDULE_CARD), so the row is in Needs you while its
-- "Create scheduled task?" card waits. The Open list answers 304 from the counters in
-- `open_list_epoch` without building the list, so without these a card raised or pressed while
-- the list sits on a 304 would never reach the row. The table carries `owner_id`, so it bumps
-- through `open_list_bump_owner` like 0591's sources. Triggers only; no row is written at apply time.

CREATE TRIGGER "schedule_change_request_open_list_epoch_insert" AFTER INSERT ON "schedule_change_request"
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION open_list_bump_owner('schedule_change_request');

CREATE TRIGGER "schedule_change_request_open_list_epoch_update" AFTER UPDATE ON "schedule_change_request"
  REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION open_list_bump_owner('schedule_change_request');

CREATE TRIGGER "schedule_change_request_open_list_epoch_delete" AFTER DELETE ON "schedule_change_request"
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION open_list_bump_owner('schedule_change_request');
