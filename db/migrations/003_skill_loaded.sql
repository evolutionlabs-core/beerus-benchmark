ALTER TABLE runs ADD COLUMN IF NOT EXISTS skill_loaded boolean;

UPDATE runs r SET skill_loaded = EXISTS (
  SELECT 1 FROM traces t
   WHERE t.run_id = r.id AND t.type = 'tool_call'
     AND ((t.body->'input')::text ~ 'skills/beerus\M'
          OR ((t.body->>'tool') ~* 'skill' AND (t.body->'input')::text LIKE '%beerus%'))
) WHERE r.skill AND r.skill_loaded IS NULL;
