-- Optional username, and whether the app shows a person by their full name or their username.
ALTER TABLE members ADD COLUMN username TEXT;
ALTER TABLE members ADD COLUMN show_as TEXT NOT NULL DEFAULT 'name' CHECK (show_as IN ('name', 'username'));
CREATE UNIQUE INDEX members_username_key ON members (lower(username)) WHERE username IS NOT NULL;
