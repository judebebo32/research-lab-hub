-- AI reviewer for tenure & promotion: a committee-style review of the whole record (ratings per area,
-- strengths, gaps, priorities) and of report drafts. Findings are prompts the faculty member acts on:
-- questions to answer, edits to entries, and text edits to drafts. Nothing changes without approval.
ALTER TABLE tenure_checks ADD COLUMN kind TEXT NOT NULL DEFAULT 'online' CHECK (kind IN ('online', 'review', 'draft'));
ALTER TABLE tenure_checks ADD COLUMN report_id INTEGER REFERENCES tenure_reports(id) ON DELETE CASCADE;
CREATE INDEX tenure_checks_kind_idx ON tenure_checks(owner_id, kind, created_at DESC);

ALTER TABLE tenure_suggestions ADD COLUMN report_id INTEGER REFERENCES tenure_reports(id) ON DELETE CASCADE;
ALTER TABLE tenure_suggestions DROP CONSTRAINT IF EXISTS tenure_suggestions_kind_check;
ALTER TABLE tenure_suggestions ADD CONSTRAINT tenure_suggestions_kind_check
  CHECK (kind IN ('new', 'correction', 'issue', 'edit', 'question', 'draft_edit'));
ALTER TABLE tenure_suggestions ADD COLUMN area TEXT;      -- teaching / research / service (review prompts)
ALTER TABLE tenure_suggestions ADD COLUMN answer TEXT;    -- the faculty member's answer to a question
