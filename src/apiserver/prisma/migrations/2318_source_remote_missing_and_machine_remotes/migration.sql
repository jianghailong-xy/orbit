-- Add SOURCE_REMOTE_MISSING to session_source_refusal_code_chk (0615) and
-- add nullable git_remotes JSONB to workspace_machine for per-machine remote reporting.
-- No preserved rows, triggers, functions, or DONE fence are touched.
-- The CHECK is added NOT VALID and validated in 2323, outside this file's ACCESS EXCLUSIVE lock.

ALTER TABLE "session" DROP CONSTRAINT IF EXISTS "session_source_refusal_code_chk";
ALTER TABLE "session" ADD CONSTRAINT "session_source_refusal_code_chk"
  CHECK ("source_refusal_code" IS NULL OR "source_refusal_code" IN (
    'PROJECT_CODEBASE_UNBOUND', 'BASE_REPO_MISMATCH', 'SOURCE_AUTHORITY_UNREACHABLE',
    'SOURCE_REMOTE_MISSING', 'BASE_REF_NOT_FOUND', 'BASE_SHA_UNAVAILABLE',
    'DEPENDENCY_BASE_NOT_LANDED', 'WORKTREE_REQUIRED', 'SOURCE_PROTOCOL_UNSUPPORTED',
    'SOURCE_PIN_IMMUTABLE', 'CODEBASE_AUTHORITY_INVALID', 'FORK_SOURCE_NOT_REACHABLE',
    'FORK_IN_BOUND_PROJECT')) NOT VALID;

ALTER TABLE "workspace_machine" ADD COLUMN IF NOT EXISTS "git_remotes" JSONB;
