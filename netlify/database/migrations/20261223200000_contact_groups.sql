-- Saved email groups for scheduling (e.g. "Thesis committee – Amy", "Whole lab + collaborators").
-- Shared by the lab owner and lab admins.
CREATE TABLE contact_groups (
  id SERIAL PRIMARY KEY,
  lab_id INTEGER NOT NULL REFERENCES labs(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  people JSONB NOT NULL DEFAULT '[]',   -- [{ "name": "...", "email": "..." }]
  created_by TEXT REFERENCES members(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX contact_groups_name ON contact_groups(lab_id, lower(name));
