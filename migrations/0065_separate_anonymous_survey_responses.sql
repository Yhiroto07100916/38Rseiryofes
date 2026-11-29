-- Anonymous surveys must not retain a direct link between a participant
-- record and an answer. Normalize historical anonymous response timestamps
-- as well, so the exact participation timestamp cannot be used as a join key.
UPDATE survey_participation
SET response_id = NULL
WHERE survey_id IN (
  SELECT id FROM surveys WHERE is_anonymous = 1
);

UPDATE survey_responses
SET submitted_at = '1970-01-01T00:00:00.000Z'
WHERE survey_id IN (
  SELECT id FROM surveys WHERE is_anonymous = 1
)
AND respondent_id IS NULL;
