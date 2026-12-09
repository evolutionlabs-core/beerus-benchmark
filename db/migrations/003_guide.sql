ALTER TABLE runs ADD COLUMN IF NOT EXISTS skill_loaded boolean;
ALTER TABLE grades DROP COLUMN IF EXISTS extra_calls;
ALTER TABLE runs ADD COLUMN IF NOT EXISTS agent_ms bigint;
ALTER TABLE batches ADD COLUMN IF NOT EXISTS skill_sha text;
ALTER TABLE batches ADD COLUMN IF NOT EXISTS cases_sha text;
