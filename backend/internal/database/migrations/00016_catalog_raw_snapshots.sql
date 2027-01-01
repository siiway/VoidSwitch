-- +goose Up
-- Raw upstream model-list snapshots per successful catalog sync, so the history
-- tab can show a git-style diff of the upstream models response between
-- consecutive syncs, plus an opt-in auto-passthrough flag on the sync settings.
ALTER TABLE public.provider_catalog_sync
    ADD COLUMN auto_passthrough boolean NOT NULL DEFAULT false;

CREATE TABLE public.provider_catalog_snapshots (
    id integer NOT NULL,
    provider_id integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    payload json NOT NULL,
    CONSTRAINT provider_catalog_snapshots_pkey PRIMARY KEY (id),
    CONSTRAINT provider_catalog_snapshots_provider_id_fkey FOREIGN KEY (provider_id)
        REFERENCES public.providers(id) ON DELETE CASCADE
);

CREATE SEQUENCE public.provider_catalog_snapshots_id_seq
    AS integer START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1;
ALTER SEQUENCE public.provider_catalog_snapshots_id_seq OWNED BY public.provider_catalog_snapshots.id;
ALTER TABLE ONLY public.provider_catalog_snapshots ALTER COLUMN id SET DEFAULT nextval('public.provider_catalog_snapshots_id_seq'::regclass);

CREATE INDEX ix_provider_catalog_snapshots_provider_created
    ON public.provider_catalog_snapshots (provider_id, created_at DESC);

-- +goose Down
DROP TABLE IF EXISTS public.provider_catalog_snapshots;
ALTER TABLE public.provider_catalog_sync DROP COLUMN IF EXISTS auto_passthrough;
