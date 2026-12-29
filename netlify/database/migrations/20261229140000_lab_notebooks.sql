-- Student lab notebooks: dated entries of what was done, seen and found, kept apart from protocols.
-- Private like student folders: only the student, the lab owner (PI) and lab admins can open them.
-- The student writes and signs each entry; signed entries are locked, and changes after that are addenda.
-- The PI or a lab admin can witness a signed entry.
CREATE TABLE notebook_entries (
  id SERIAL PRIMARY KEY,
  lab_id INTEGER NOT NULL REFERENCES labs(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  entry_date DATE NOT NULL,
  title TEXT NOT NULL,
  project TEXT,                                   -- groups entries, e.g. "Biochar from rice husk"
  protocol_id INTEGER REFERENCES protocols(id) ON DELETE SET NULL,
  protocol_version INTEGER,                       -- which version of the protocol was followed
  objective TEXT,
  activities TEXT,                                -- rich text: what was done (procedure, deviations, times, amounts)
  observations TEXT,                              -- rich text: observations, data and results
  next_steps TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}',
  file_ids INTEGER[] NOT NULL DEFAULT '{}',       -- linked files in the student's folder
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'signed')),
  signed_at TIMESTAMPTZ,
  witnessed_by TEXT REFERENCES members(id) ON DELETE SET NULL,
  witnessed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX notebook_entries_student_idx ON notebook_entries(lab_id, student_id, entry_date DESC);

CREATE TABLE notebook_addenda (
  id SERIAL PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES notebook_entries(id) ON DELETE CASCADE,
  author_id TEXT REFERENCES members(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'addendum' CHECK (kind IN ('addendum', 'comment')),  -- addendum: by the student; comment: by the PI/admin
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX notebook_addenda_entry_idx ON notebook_addenda(entry_id);

-- Photos pasted into a notebook entry belong to that entry (visible to whoever can open the notebook).
ALTER TABLE media ADD COLUMN notebook_entry_id INTEGER REFERENCES notebook_entries(id) ON DELETE SET NULL;
