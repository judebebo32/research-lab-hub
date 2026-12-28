-- Weekly online check of the tenure record: scholarly databases (ORCID, OpenAlex, Crossref) and watched
-- news pages are compared with the record; AI agents audit it for mistakes. Everything becomes a suggestion
-- that the faculty member approves or dismisses. Private to that person.

CREATE TABLE tenure_checks (
  id SERIAL PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  lab_id INTEGER REFERENCES labs(id) ON DELETE SET NULL,
  automatic BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'error')),
  summary JSONB,          -- counts, citation metrics, sources reached
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);
CREATE INDEX tenure_checks_owner_idx ON tenure_checks(owner_id, created_at DESC);

CREATE TABLE tenure_suggestions (
  id SERIAL PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  check_id INTEGER REFERENCES tenure_checks(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('new', 'correction', 'issue')),
  activity_id INTEGER REFERENCES pi_activities(id) ON DELETE CASCADE,  -- the entry a correction/issue is about
  item JSONB,             -- new entry fields
  patch JSONB,            -- field changes for an existing entry
  reason TEXT NOT NULL,
  severity TEXT,          -- high / medium / low (issues)
  source TEXT,            -- e.g. "OpenAlex", "ORCID", "Crossref", "Bucknell news", "AI review"
  source_url TEXT,
  key TEXT NOT NULL,      -- stable identity so a dismissed suggestion is not raised again
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ,
  UNIQUE (owner_id, key)
);
CREATE INDEX tenure_suggestions_open_idx ON tenure_suggestions(owner_id, status);

ALTER TABLE ai_jobs DROP CONSTRAINT IF EXISTS ai_jobs_kind_check;
ALTER TABLE ai_jobs ADD CONSTRAINT ai_jobs_kind_check CHECK (kind IN ('tenure', 'protocol', 'log', 'check'));
