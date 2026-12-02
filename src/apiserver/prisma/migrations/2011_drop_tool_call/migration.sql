-- The tool_call table is gone: every reader and writer moved to run_event (ingest stopped writing it on 2026-12-01).
DROP TABLE IF EXISTS "tool_call";
