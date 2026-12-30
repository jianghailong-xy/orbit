ALTER TABLE managed_service
  ADD COLUMN pod_failure_times timestamptz(3)[] NOT NULL DEFAULT '{}';

ALTER TABLE managed_service_release
  ADD COLUMN filesystem_ready_at timestamptz(3);
