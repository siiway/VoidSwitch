-- +goose Up
-- Provider model catalog: per-provider sync configuration/status, the last valid
-- discovery snapshot, operator-entered extra models, and the recent real-changes
-- history. Discovery is metadata only: it never registers, routes, authorizes or
-- enables passthrough.
CREATE TABLE public.provider_catalog_sync (
    provider_id integer NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    interval_seconds integer DEFAULT 0 NOT NULL,
    sync_url character varying(512) DEFAULT ''::character varying NOT NULL,
    sync_method character varying(8) DEFAULT 'GET'::character varying NOT NULL,
    sync_key_id integer,
    config_version integer DEFAULT 1 NOT NULL,
    source_fingerprint character varying(512) DEFAULT ''::character varying NOT NULL,
    last_attempt_at timestamp with time zone,
    last_success_at timestamp with time zone,
    last_error text,
    auth_failed boolean DEFAULT false NOT NULL,
    consecutive_failures integer DEFAULT 0 NOT NULL,
    model_count integer DEFAULT 0 NOT NULL,
    empty_pending boolean DEFAULT false NOT NULL,
    overlap_prompted boolean DEFAULT false NOT NULL,
    overlap_prompt json DEFAULT '[]'::json NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT provider_catalog_sync_pkey PRIMARY KEY (provider_id),
    CONSTRAINT provider_catalog_sync_provider_id_fkey FOREIGN KEY (provider_id)
        REFERENCES public.providers(id) ON DELETE CASCADE,
    CONSTRAINT provider_catalog_sync_sync_key_id_fkey FOREIGN KEY (sync_key_id)
        REFERENCES public.api_keys(id) ON DELETE SET NULL
);

CREATE TABLE public.provider_catalog_models (
    id integer NOT NULL,
    provider_id integer NOT NULL,
    upstream_model_id character varying(255) NOT NULL,
    display_name character varying(255),
    description text,
    limit_context integer,
    limit_input integer,
    limit_output integer,
    modalities json DEFAULT '{}'::json NOT NULL,
    capabilities json DEFAULT '{}'::json NOT NULL,
    extra json DEFAULT '{}'::json NOT NULL,
    structured json DEFAULT '{}'::json NOT NULL,
    first_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT provider_catalog_models_pkey PRIMARY KEY (id),
    CONSTRAINT provider_catalog_models_provider_id_fkey FOREIGN KEY (provider_id)
        REFERENCES public.providers(id) ON DELETE CASCADE,
    CONSTRAINT provider_catalog_models_unique UNIQUE (provider_id, upstream_model_id)
);

CREATE SEQUENCE public.provider_catalog_models_id_seq
    AS integer START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1;
ALTER SEQUENCE public.provider_catalog_models_id_seq OWNED BY public.provider_catalog_models.id;
ALTER TABLE ONLY public.provider_catalog_models ALTER COLUMN id SET DEFAULT nextval('public.provider_catalog_models_id_seq'::regclass);

CREATE TABLE public.provider_extra_models (
    id integer NOT NULL,
    provider_id integer NOT NULL,
    upstream_model_id character varying(255) NOT NULL,
    display_name character varying(255),
    description text,
    limit_context integer,
    limit_input integer,
    limit_output integer,
    modalities json DEFAULT '{}'::json NOT NULL,
    capabilities json DEFAULT '{}'::json NOT NULL,
    extra json DEFAULT '{}'::json NOT NULL,
    structured json DEFAULT '{}'::json NOT NULL,
    source character varying(16) DEFAULT 'manual'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT provider_extra_models_pkey PRIMARY KEY (id),
    CONSTRAINT provider_extra_models_provider_id_fkey FOREIGN KEY (provider_id)
        REFERENCES public.providers(id) ON DELETE CASCADE,
    CONSTRAINT provider_extra_models_unique UNIQUE (provider_id, upstream_model_id)
);

CREATE SEQUENCE public.provider_extra_models_id_seq
    AS integer START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1;
ALTER SEQUENCE public.provider_extra_models_id_seq OWNED BY public.provider_extra_models.id;
ALTER TABLE ONLY public.provider_extra_models ALTER COLUMN id SET DEFAULT nextval('public.provider_extra_models_id_seq'::regclass);

CREATE TABLE public.provider_catalog_changes (
    id integer NOT NULL,
    provider_id integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    kind character varying(16) NOT NULL,
    upstream_model_id character varying(255) NOT NULL,
    before json,
    after json,
    CONSTRAINT provider_catalog_changes_pkey PRIMARY KEY (id),
    CONSTRAINT provider_catalog_changes_provider_id_fkey FOREIGN KEY (provider_id)
        REFERENCES public.providers(id) ON DELETE CASCADE
);

CREATE SEQUENCE public.provider_catalog_changes_id_seq
    AS integer START WITH 1 INCREMENT BY 1 NO MINVALUE NO MAXVALUE CACHE 1;
ALTER SEQUENCE public.provider_catalog_changes_id_seq OWNED BY public.provider_catalog_changes.id;
ALTER TABLE ONLY public.provider_catalog_changes ALTER COLUMN id SET DEFAULT nextval('public.provider_catalog_changes_id_seq'::regclass);

CREATE INDEX ix_provider_catalog_changes_provider_created
    ON public.provider_catalog_changes (provider_id, created_at);

-- Every existing provider gets a sync row. Legacy providers start with automatic
-- sync OFF (an operator opts them in), matching the upgrade contract.
INSERT INTO public.provider_catalog_sync (provider_id, enabled, config_version)
SELECT id, false, 1 FROM public.providers;

-- Anthropic-style base URLs now include the version segment, so a bare host such
-- as https://api.anthropic.com becomes https://api.anthropic.com/v1 and the
-- message/models suffixes drop their own /v1. Append /v1 only when the stored
-- path does not already carry a version, so the effective URL is unchanged.
UPDATE public.providers
SET base_url = regexp_replace(rtrim(base_url, '/'), '/+$', '') || '/v1'
WHERE type IN ('anthropic', 'claude-code')
  AND base_url <> ''
  AND rtrim(base_url, '/') !~ '/v[0-9]+[a-z0-9]*$';

-- Seed extra models from the legacy sources so no hand-entered id is lost.
-- 1) legacy providers.models (string entries; objects are tolerated by taking
--    their id/name if one is ever present)
INSERT INTO public.provider_extra_models (provider_id, upstream_model_id, source)
SELECT p.id, btrim(v.model), 'legacy'
FROM public.providers p
CROSS JOIN LATERAL json_array_elements(CASE WHEN json_typeof(p.models) = 'array' THEN p.models ELSE '[]'::json END) AS m(value)
CROSS JOIN LATERAL (
  SELECT CASE WHEN json_typeof(m.value) = 'object'
              THEN COALESCE(NULLIF(btrim(m.value->>'id'), ''), btrim(m.value->>'name'))
              ELSE btrim(m.value #>> '{}')
         END AS model
) AS v
WHERE v.model IS NOT NULL AND v.model <> ''
ON CONFLICT (provider_id, upstream_model_id) DO NOTHING;

-- 2) route upstreams (the free-typed upstream id)
INSERT INTO public.provider_extra_models (provider_id, upstream_model_id, source)
SELECT DISTINCT ru.provider_id, btrim(ru.upstream_model), 'route'
FROM public.route_upstreams ru
WHERE ru.provider_id IS NOT NULL AND btrim(ru.upstream_model) <> ''
ON CONFLICT (provider_id, upstream_model_id) DO NOTHING;

-- 3) passthrough whitelists: the real upstream id is the "=> upstream" part
-- (minus any "@ pool" suffix), or the exposed id when there is no arrow. The
-- column holds either legacy strings or structured {exposed,upstream,pool}
-- objects, so each element is handled by its JSON type.
WITH entries AS (
  SELECT p.id,
         CASE WHEN json_typeof(e.value) = 'object'
              THEN btrim(COALESCE(NULLIF(e.value->>'upstream', ''), e.value->>'exposed'))
              ELSE btrim(regexp_replace(e.value #>> '{}', '^[^=]*=>', ''))
         END AS ref
  FROM public.providers p
  CROSS JOIN LATERAL json_array_elements(CASE WHEN json_typeof(p.passthrough_models) = 'array' THEN p.passthrough_models ELSE '[]'::json END) AS e(value)
), parsed AS (
  SELECT id, btrim(CASE WHEN ref LIKE '@cf/%' THEN '@' || split_part(substr(ref, 2), '@', 1)
                        ELSE split_part(ref, '@', 1) END) AS model FROM entries
)
INSERT INTO public.provider_extra_models (provider_id, upstream_model_id, source)
SELECT DISTINCT id, model, 'passthrough' FROM parsed WHERE model <> ''
ON CONFLICT (provider_id, upstream_model_id) DO NOTHING;

-- +goose Down
DROP TABLE public.provider_catalog_changes;
DROP SEQUENCE IF EXISTS public.provider_catalog_changes_id_seq;
DROP TABLE public.provider_extra_models;
DROP SEQUENCE IF EXISTS public.provider_extra_models_id_seq;
DROP TABLE public.provider_catalog_models;
DROP SEQUENCE IF EXISTS public.provider_catalog_models_id_seq;
DROP TABLE public.provider_catalog_sync;
-- Base URLs are left as migrated; reverting the suffix change would risk
-- producing broken URLs, so the Down block does not touch provider rows.
