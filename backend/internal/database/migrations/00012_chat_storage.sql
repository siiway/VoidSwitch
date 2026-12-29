-- +goose Up
CREATE TABLE chat_conversations (
    id serial PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    title varchar(200) NOT NULL,
    model varchar(255) NOT NULL,
    persona_revision_id integer,
    archived_at timestamptz,
    last_activity_at timestamptz NOT NULL DEFAULT now(),
    bytes bigint NOT NULL DEFAULT 0 CHECK (bytes >= 0),
    UNIQUE (id, user_id)
);
CREATE INDEX chat_conversations_list ON chat_conversations (user_id, (archived_at IS NULL), last_activity_at DESC, id DESC);
CREATE INDEX chat_conversations_cleanup ON chat_conversations (user_id, last_activity_at, id);

CREATE TABLE chat_runs (
    id serial PRIMARY KEY,
    conversation_id integer NOT NULL,
    user_id integer NOT NULL,
    message_id integer,
    client_key varchar(255) NOT NULL,
    model varchar(255) NOT NULL,
    state varchar(32) NOT NULL,
    lease_until timestamptz NOT NULL,
    reserved_bytes bigint NOT NULL DEFAULT 0 CHECK (reserved_bytes >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (conversation_id, user_id) REFERENCES chat_conversations(id, user_id) ON DELETE CASCADE,
    UNIQUE (conversation_id, client_key),
    UNIQUE (id, conversation_id)
);
CREATE UNIQUE INDEX chat_runs_active ON chat_runs (conversation_id) WHERE state IN ('running','waiting');
CREATE INDEX chat_runs_expiry ON chat_runs (lease_until) WHERE state IN ('running','waiting');
CREATE INDEX chat_runs_reservations ON chat_runs (user_id) WHERE state IN ('running','waiting');

CREATE TABLE chat_messages (
    id serial PRIMARY KEY,
    conversation_id integer NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
    seq integer NOT NULL,
    run_id integer,
    role varchar(32) NOT NULL,
    content text NOT NULL,
    state varchar(32) NOT NULL,
    bytes bigint NOT NULL DEFAULT 0 CHECK (bytes = octet_length(content)),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (conversation_id, seq),
    UNIQUE (id, conversation_id),
    FOREIGN KEY (run_id, conversation_id) REFERENCES chat_runs(id, conversation_id) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX chat_messages_run ON chat_messages (run_id);
ALTER TABLE chat_runs ADD FOREIGN KEY (message_id, conversation_id) REFERENCES chat_messages(id, conversation_id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX chat_runs_message ON chat_runs (message_id);

CREATE TABLE chat_usage (
    user_id integer PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    conversations integer NOT NULL DEFAULT 0 CHECK (conversations >= 0),
    used_bytes bigint NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
    reserved_bytes bigint NOT NULL DEFAULT 0 CHECK (reserved_bytes >= 0)
);
CREATE TABLE chat_policies (
    user_id integer UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    role_group_id integer UNIQUE REFERENCES role_groups(id) ON DELETE CASCADE,
    max_conversations integer CHECK (max_conversations BETWEEN 1 AND 1000000),
    max_bytes bigint CHECK (max_bytes BETWEEN 1 AND 1099511627776),
    auto_cleanup boolean,
    CHECK (num_nonnulls(user_id, role_group_id) = 1)
);

-- +goose Down
SELECT 1;
