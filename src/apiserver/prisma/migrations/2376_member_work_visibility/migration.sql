ALTER TABLE account_member ADD COLUMN new_work_visibility work_visibility NOT NULL DEFAULT 'PRIVATE';
ALTER TABLE account ADD COLUMN preferences jsonb NOT NULL DEFAULT '{}';

CREATE TABLE work_move_request (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
  work_id uuid NOT NULL,
  kind text NOT NULL,
  requested_by_id uuid NOT NULL,
  decided_by_id uuid,
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING', 'APPROVED', 'DECLINED')),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  decided_at timestamptz(3)
);
CREATE INDEX work_move_request_account_id_state_idx ON work_move_request(account_id, state);
CREATE UNIQUE INDEX work_move_request_pending_idx ON work_move_request(account_id, work_id) WHERE state = 'PENDING';

ALTER TABLE session ADD COLUMN handed_over_to_owners boolean NOT NULL DEFAULT false;
ALTER TABLE task ADD COLUMN handed_over_to_owners boolean NOT NULL DEFAULT false;
ALTER TABLE project ADD COLUMN handed_over_to_owners boolean NOT NULL DEFAULT false;
ALTER TABLE schedule ADD COLUMN handed_over_to_owners boolean NOT NULL DEFAULT false;
