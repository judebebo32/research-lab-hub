-- Private student folders and lab messaging.

-- Each student has one folder per lab. Only that student, the lab owner and lab admins can open it.
-- File bytes live in Netlify Blobs (store "student-files", keys "<id>/<chunk>").
CREATE TABLE student_files (
  id SERIAL PRIMARY KEY,
  lab_id INTEGER NOT NULL REFERENCES labs(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE, -- whose folder
  uploaded_by TEXT REFERENCES members(id) ON DELETE SET NULL,
  subfolder TEXT,                                                    -- optional grouping, e.g. "HPLC runs"
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size BIGINT NOT NULL,
  chunk_size INTEGER NOT NULL,
  chunks INTEGER NOT NULL,
  notes TEXT,
  complete BOOLEAN NOT NULL DEFAULT FALSE,
  drive_file_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX student_files_folder_idx ON student_files(lab_id, student_id);

-- Conversations: lab channels (everyone in the lab) and direct messages (participants only).
CREATE TABLE conversations (
  id SERIAL PRIMARY KEY,
  lab_id INTEGER NOT NULL REFERENCES labs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('channel', 'dm')),
  name TEXT,                       -- channels only
  topic TEXT,
  staff_only_posting BOOLEAN NOT NULL DEFAULT FALSE,  -- e.g. #announcements
  dm_key TEXT UNIQUE,              -- "<lab>:<memberA>:<memberB>" (sorted) for DMs
  created_by TEXT REFERENCES members(id) ON DELETE SET NULL,
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX conversations_lab_idx ON conversations(lab_id);
CREATE UNIQUE INDEX conversations_channel_name ON conversations(lab_id, lower(name)) WHERE kind = 'channel';

CREATE TABLE conversation_participants (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  PRIMARY KEY (conversation_id, member_id)
);
CREATE INDEX conversation_participants_member_idx ON conversation_participants(member_id);

CREATE TABLE messages (
  id SERIAL PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  author_id TEXT REFERENCES members(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  is_announcement BOOLEAN NOT NULL DEFAULT FALSE,
  emailed_count INTEGER,
  edited_at TIMESTAMPTZ,
  deleted BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX messages_conversation_idx ON messages(conversation_id, id);

CREATE TABLE message_reads (
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  last_read_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, member_id)
);
