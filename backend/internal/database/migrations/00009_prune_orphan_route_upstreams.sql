-- +goose Up
-- Deleting a provider only set route_upstreams.provider_id to NULL, leaving blank
-- upstreams (and blank upstream groups) on every model that used it. Nothing can
-- serve through such a row, so remove the ones already left behind.
DELETE FROM public.route_upstreams WHERE provider_id IS NULL;

-- +goose Down
SELECT 1;
