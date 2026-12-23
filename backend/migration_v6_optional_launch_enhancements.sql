-- Optional Launch Enhancements Migration (v6)
-- Note: Current backend runtime remains 100% compatible with the existing schema.
-- Apply these statements in Supabase SQL Editor only when you are ready to adopt
-- persistent read/unread job state and explicit CGPA / skills profile columns.

-- 1. Optional profile fields for CGPA and explicit skills list
ALTER TABLE IF EXISTS public.user_profile
    ADD COLUMN IF NOT EXISTS cgpa NUMERIC(4,2),
    ADD COLUMN IF NOT EXISTS skills TEXT[] DEFAULT '{}'::TEXT[];

-- 2. Optional Postgres-backed viewed jobs table (replaces local data_viewed_jobs.json)
CREATE TABLE IF NOT EXISTS public.viewed_jobs (
    user_id TEXT NOT NULL,
    job_id UUID NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
    viewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, job_id)
);

-- 3. Optional RLS hardening if Supabase anon/authenticated roles are ever exposed directly
ALTER TABLE IF EXISTS public.viewed_jobs ENABLE ROW LEVEL SECURITY;
