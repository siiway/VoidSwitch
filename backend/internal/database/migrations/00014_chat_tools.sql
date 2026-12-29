-- +goose Up
CREATE UNIQUE INDEX chat_run_tool_owner ON chat_runs(id,conversation_id,user_id);
CREATE TABLE chat_grants (
    conversation_id bigint NOT NULL,
    user_id bigint NOT NULL,
    scope varchar(128) NOT NULL,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (conversation_id,scope),
    FOREIGN KEY (conversation_id,user_id) REFERENCES chat_conversations(id,user_id) ON DELETE CASCADE
);
CREATE TABLE chat_approvals (
    id bigserial PRIMARY KEY,
    conversation_id bigint NOT NULL,
    user_id bigint NOT NULL,
    run_id bigint NOT NULL,
    call_id varchar(256) NOT NULL,
    action varchar(128) NOT NULL,
    resource varchar(256) NOT NULL,
    digest varchar(64) NOT NULL,
    ciphertext text NOT NULL,
    state varchar(24) NOT NULL,
    basis varchar(24) NOT NULL,
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    consumed_at timestamptz,
    UNIQUE (run_id,call_id),
    FOREIGN KEY (run_id,conversation_id,user_id) REFERENCES chat_runs(id,conversation_id,user_id) ON DELETE CASCADE
);
CREATE INDEX chat_pending ON chat_approvals(conversation_id,state,expires_at);

-- +goose Down
SELECT 1;
