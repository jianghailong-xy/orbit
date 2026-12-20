-- Widen session_source_refusal_code_chk with CHECKOUT_FAILED (project-source-contract §10.1,
-- G7). The closed set is restated whole — PostgreSQL has no "add one value" — on top of the set
-- 2320_source_work_dir_not_git left in force (its fourteen codes, none retired since). Purely
-- additive: no existing row can hold the new code, so NOT VALID is honest and nothing needs validating.
ALTER TABLE "session" DROP CONSTRAINT IF EXISTS "session_source_refusal_code_chk";
ALTER TABLE "session" ADD CONSTRAINT "session_source_refusal_code_chk"
  CHECK ("source_refusal_code" IS NULL OR "source_refusal_code" IN (
    'PROJECT_CODEBASE_UNBOUND', 'BASE_REPO_MISMATCH', 'SOURCE_AUTHORITY_UNREACHABLE',
    'SOURCE_REMOTE_MISSING', 'SOURCE_WORK_DIR_NOT_GIT', 'BASE_REF_NOT_FOUND', 'BASE_SHA_UNAVAILABLE',
    'DEPENDENCY_BASE_NOT_LANDED', 'WORKTREE_REQUIRED', 'CHECKOUT_FAILED', 'SOURCE_PROTOCOL_UNSUPPORTED',
    'SOURCE_PIN_IMMUTABLE', 'CODEBASE_AUTHORITY_INVALID', 'FORK_SOURCE_NOT_REACHABLE',
    'FORK_IN_BOUND_PROJECT')) NOT VALID;
