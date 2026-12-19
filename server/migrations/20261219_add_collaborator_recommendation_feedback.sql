-- Store per-viewer recommendation feedback and hidden candidates.
CREATE TABLE IF NOT EXISTS public.collaborator_recommendation_feedback (
    viewer_user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    candidate_user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    feedback_type character varying(20) NOT NULL CHECK (feedback_type IN ('useful', 'not_relevant', 'hidden')),
    updated_at timestamp without time zone NOT NULL DEFAULT now(),
    CONSTRAINT collaborator_recommendation_feedback_pkey PRIMARY KEY (viewer_user_id, candidate_user_id),
    CONSTRAINT collaborator_recommendation_feedback_not_self_check CHECK (viewer_user_id <> candidate_user_id)
);

CREATE INDEX IF NOT EXISTS idx_collaborator_feedback_candidate
    ON public.collaborator_recommendation_feedback (candidate_user_id);
