-- +goose Up
-- Link request-log rows to the chat conversation/message/run they served.
-- Nullable and unconstrained: deleting a conversation must not cascade into
-- billing or audit rows, and non-chat traffic simply leaves the columns NULL.
ALTER TABLE public.request_logs
    ADD COLUMN conversation_id integer,
    ADD COLUMN message_id integer,
    ADD COLUMN run_id integer;

CREATE INDEX ix_request_logs_chat_link
    ON public.request_logs (conversation_id, message_id, run_id)
    WHERE conversation_id IS NOT NULL;

-- +goose Down
SELECT 1;
