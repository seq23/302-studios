-- A founding tester's "free until" day, kept with the hand-over row. A date means "founding tester"; no date means an
-- ordinary studio, so the two can never disagree. Team-only: it is not in the signed registry a deploy reads, and
-- nothing is charged or sent from it. Additive only; every existing studio keeps NULL (nothing new shows).
ALTER TABLE team_handovers ADD COLUMN tester_free_until TEXT CHECK (tester_free_until IS NULL OR tester_free_until GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]');
