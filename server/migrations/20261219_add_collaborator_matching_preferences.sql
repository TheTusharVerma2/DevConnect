-- Add opt-in and signal controls for collaborator matching.
-- Discovery defaults to off for every existing and future profile.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS collaborator_discoverable boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS collaborator_match_skills boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS collaborator_match_interests boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS collaborator_match_selected_repos boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS collaborator_interests text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD COLUMN IF NOT EXISTS collaborator_looking_for varchar(500);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'profiles_collaborator_interests_count_check'
      AND conrelid = 'public.profiles'::regclass
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_collaborator_interests_count_check
      CHECK (cardinality(collaborator_interests) <= 20);
  END IF;
END $$;
