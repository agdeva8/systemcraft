-- Supabase schema for SystemCraft
-- Run this in the Supabase SQL Editor to set up the saved_sessions table.
-- The persistence module auto-creates this via REST API if SUPABASE_SERVICE_ROLE_KEY is set.

CREATE TABLE IF NOT EXISTS saved_sessions (
    saved_id TEXT PRIMARY KEY,
    label TEXT NOT NULL DEFAULT '',
    session_id TEXT NOT NULL,
    scenario TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT '',
    concept_slug TEXT NOT NULL DEFAULT '',
    running_components JSONB DEFAULT '[]'::jsonb,
    display_vus INTEGER DEFAULT 0,
    user_tag TEXT NOT NULL,
    saved_at BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_saved_sessions_user_tag ON saved_sessions(user_tag);
CREATE INDEX IF NOT EXISTS idx_saved_sessions_user_concept ON saved_sessions(user_tag, concept_slug);
CREATE INDEX IF NOT EXISTS idx_saved_sessions_session_id ON saved_sessions(session_id);

-- Enable Row Level Security (optional — service_role bypasses RLS)
ALTER TABLE saved_sessions ENABLE ROW LEVEL SECURITY;

-- Allow service_role full access (already the default via PostgREST headers)
CREATE POLICY "service_role_full_access" ON saved_sessions
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

-- Allow users to read only their own sessions (for future client-side queries)
CREATE POLICY "users_read_own_sessions" ON saved_sessions
    FOR SELECT
    TO authenticated
    USING (user_tag = auth.uid()::text);

CREATE POLICY "users_insert_own_sessions" ON saved_sessions
    FOR INSERT
    TO authenticated
    WITH CHECK (user_tag = auth.uid()::text);

CREATE POLICY "users_delete_own_sessions" ON saved_sessions
    FOR DELETE
    TO authenticated
    USING (user_tag = auth.uid()::text);
