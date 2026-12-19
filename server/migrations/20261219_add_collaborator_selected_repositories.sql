-- Persist only public GitHub repositories the profile owner explicitly selects.
CREATE TABLE IF NOT EXISTS public.collaborator_selected_repositories (
    user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    repository_id bigint NOT NULL CHECK (repository_id > 0),
    full_name character varying(200) NOT NULL,
    html_url text NOT NULL,
    description character varying(500),
    language character varying(100),
    selected_at timestamp without time zone NOT NULL DEFAULT now(),
    CONSTRAINT collaborator_selected_repositories_pkey PRIMARY KEY (user_id, repository_id)
);
