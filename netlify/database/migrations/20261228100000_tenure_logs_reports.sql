-- Daily logs and generated reports for the private tenure & promotion record.
-- Like pi_activities, these belong to one faculty member (owner_id) and are visible only to them.

CREATE TABLE tenure_logs (
  id SERIAL PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  log_date DATE NOT NULL,
  body TEXT NOT NULL,
  ai_job_id INTEGER,                 -- the AI job that sorted this log into record entries
  added_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX tenure_logs_owner_idx ON tenure_logs(owner_id, log_date DESC);

CREATE TABLE tenure_reports (
  id SERIAL PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  lab_id INTEGER REFERENCES labs(id) ON DELETE SET NULL,   -- whose AI allowance it used
  kind TEXT NOT NULL CHECK (kind IN ('weekly', 'monthly', 'annual', 'dossier', 'custom')),
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  title TEXT NOT NULL,
  instructions TEXT,
  use_ai BOOLEAN NOT NULL DEFAULT TRUE,
  automatic BOOLEAN NOT NULL DEFAULT FALSE,
  send_email BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'error')),
  content TEXT,                      -- Markdown
  error TEXT,
  emailed_at TIMESTAMPTZ,
  email_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX tenure_reports_owner_idx ON tenure_reports(owner_id, created_at DESC);
CREATE UNIQUE INDEX tenure_reports_auto_once ON tenure_reports(owner_id, kind, period_start) WHERE automatic;

-- AI jobs can now also sort a daily log into record entries.
ALTER TABLE ai_jobs DROP CONSTRAINT IF EXISTS ai_jobs_kind_check;
ALTER TABLE ai_jobs ADD CONSTRAINT ai_jobs_kind_check CHECK (kind IN ('tenure', 'protocol', 'log'));

-- Every record entry belongs to one dossier area: Teaching, Research or Service.
ALTER TABLE pi_activities ADD COLUMN area TEXT CHECK (area IN ('teaching', 'research', 'service'));
UPDATE pi_activities SET area = CASE
  WHEN category IN ('teaching', 'mentoring') THEN 'teaching'
  WHEN category IN ('service', 'outreach') THEN 'service'
  ELSE 'research' END;
