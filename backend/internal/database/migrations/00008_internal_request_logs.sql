-- +goose Up
-- Operator-side upstream calls (OAuth login/refresh, provider model-list fetch)
-- are logged too, and their contents are not client traffic. Give them a level
-- of their own so the client capture settings never apply: 5 marks them.
COMMENT ON COLUMN public.request_logs.log_level IS
    '1 chain only, 2 +headers, 3 +bodies, 4 error body, 5 operator-side call (OAuth / provider catalog), 0 legacy';

-- Two paths read operator-side rows: the Logs list (filtered by `log_level <> 5`
-- plus a ts range) and the cleanup that strips expired debug detail. A partial
-- index keeps the second bounded by ts without bloating the client rows.
CREATE INDEX IF NOT EXISTS ix_request_logs_internal
    ON public.request_logs USING btree (ts) WHERE log_level = 5;

-- +goose Down
DROP INDEX IF EXISTS public.ix_request_logs_internal;
COMMENT ON COLUMN public.request_logs.log_level IS NULL;
