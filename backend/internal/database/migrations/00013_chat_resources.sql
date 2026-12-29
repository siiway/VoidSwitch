-- +goose Up
CREATE TABLE chat_persona_revisions (
    id SERIAL PRIMARY KEY,
    persona_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    current BOOLEAN NOT NULL DEFAULT false,
    name TEXT NOT NULL,
    prompt TEXT NOT NULL,
    skill_ids TEXT NOT NULL,
    mcp_ids TEXT NOT NULL,
    bytes BIGINT NOT NULL CHECK (bytes >= 0),
    UNIQUE (user_id, id)
);
CREATE UNIQUE INDEX chat_persona_current ON chat_persona_revisions(user_id, persona_id) WHERE current;
CREATE UNIQUE INDEX chat_persona_name ON chat_persona_revisions(user_id, name) WHERE current;
ALTER TABLE chat_conversations ADD CONSTRAINT chat_persona_owner FOREIGN KEY (user_id, persona_revision_id)
    REFERENCES chat_persona_revisions(user_id, id);
CREATE INDEX chat_conversation_revision ON chat_conversations(user_id, persona_revision_id);

-- +goose StatementBegin
CREATE FUNCTION chat_release_persona_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM chat_persona_revisions p
    WHERE p.user_id = OLD.user_id AND p.id = OLD.persona_revision_id AND NOT p.current
      AND NOT EXISTS (SELECT 1 FROM chat_conversations c WHERE c.user_id = p.user_id AND c.persona_revision_id = p.id);
    RETURN NULL;
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER chat_release_persona_revision AFTER UPDATE OF persona_revision_id OR DELETE ON chat_conversations
    FOR EACH ROW WHEN (OLD.persona_revision_id IS NOT NULL) EXECUTE FUNCTION chat_release_persona_revision();

CREATE TABLE chat_skills (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    files TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT false,
    version INTEGER NOT NULL,
    bytes BIGINT NOT NULL CHECK (bytes >= 0),
    UNIQUE (user_id, name)
);
CREATE TABLE chat_mcp_services (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    url TEXT NOT NULL,
    transport TEXT NOT NULL CHECK (transport IN ('http', 'sse')),
    enabled BOOLEAN NOT NULL DEFAULT false,
    group_ids TEXT
);
CREATE TABLE chat_mcp_credentials (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    service_id INTEGER NOT NULL REFERENCES chat_mcp_services(id) ON DELETE CASCADE,
    ciphertext TEXT NOT NULL,
    bytes BIGINT NOT NULL CHECK (bytes >= 0),
    PRIMARY KEY (user_id, service_id)
);

-- +goose Down
SELECT 1;
