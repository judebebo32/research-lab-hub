-- Meeting scheduling: the organizer offers time options, invitees mark when they're free
-- through a personal link (no login), and the organizer books one time and sends a calendar invite.

CREATE TABLE meeting_polls (
  id SERIAL PRIMARY KEY,
  lab_id INTEGER NOT NULL REFERENCES labs(id) ON DELETE CASCADE,
  organizer_id TEXT REFERENCES members(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT,
  duration_min INTEGER NOT NULL CHECK (duration_min BETWEEN 5 AND 480),
  timezone TEXT NOT NULL,                       -- organizer's IANA zone, e.g. America/New_York
  public_token TEXT NOT NULL UNIQUE,            -- shareable link anyone can use to add themselves
  allow_public BOOLEAN NOT NULL DEFAULT TRUE,
  deadline TIMESTAMPTZ,                         -- optional "please reply by"
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'scheduled', 'cancelled')),
  final_start TIMESTAMPTZ,
  final_end TIMESTAMPTZ,
  meeting_link TEXT,                            -- Zoom (or other) link pasted by the organizer
  meeting_details TEXT,                         -- meeting ID, passcode, room, agenda...
  calendar_event_id TEXT,                       -- Google Calendar event, when sent through Google
  calendar_event_link TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX meeting_polls_lab_idx ON meeting_polls(lab_id, created_at DESC);

CREATE TABLE poll_slots (
  id SERIAL PRIMARY KEY,
  poll_id INTEGER NOT NULL REFERENCES meeting_polls(id) ON DELETE CASCADE,
  starts_at TIMESTAMPTZ NOT NULL,
  UNIQUE (poll_id, starts_at)
);

CREATE TABLE poll_invitees (
  id SERIAL PRIMARY KEY,
  poll_id INTEGER NOT NULL REFERENCES meeting_polls(id) ON DELETE CASCADE,
  name TEXT,
  email TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,                   -- personal link
  member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
  self_added BOOLEAN NOT NULL DEFAULT FALSE,    -- came in through the shareable link
  timezone TEXT,
  comment TEXT,
  invited_at TIMESTAMPTZ,
  reminded_at TIMESTAMPTZ,
  responded_at TIMESTAMPTZ,
  include_in_invite BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (poll_id, email)
);

CREATE TABLE poll_answers (
  invitee_id INTEGER NOT NULL REFERENCES poll_invitees(id) ON DELETE CASCADE,
  slot_id INTEGER NOT NULL REFERENCES poll_slots(id) ON DELETE CASCADE,
  answer TEXT NOT NULL DEFAULT 'yes' CHECK (answer IN ('yes', 'maybe')),
  PRIMARY KEY (invitee_id, slot_id)
);
