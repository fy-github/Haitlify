-- A task request is not a text/Hermes turn. Keep its durable provenance in a
-- normalized ledger, without fabricating SUBMITTED/COMPLETED chat messages.
-- Historical generation request keys retain their actor/project scope; new
-- conversation requests use an opaque server-generated generation request key.
CREATE TABLE assistant_conversation_generation_requests (
    conversation_id VARCHAR(36) NOT NULL,
    request_id VARCHAR(64) NOT NULL,
    generation_id VARCHAR(36) NOT NULL,
    task_type VARCHAR(64) NOT NULL,
    request_digest VARCHAR(64) NOT NULL,
    target_revision VARCHAR(128) NOT NULL,
    admission_state VARCHAR(32) NOT NULL,
    PRIMARY KEY (conversation_id, request_id),
    CONSTRAINT uq_conversation_generation UNIQUE (generation_id),
    CONSTRAINT fk_generation_request_conversation FOREIGN KEY (conversation_id) REFERENCES assistant_conversations(id),
    CONSTRAINT fk_generation_request_generation FOREIGN KEY (generation_id) REFERENCES assistant_generations(id),
    CONSTRAINT chk_conversation_generation_task CHECK (task_type = 'web_case_generation')
);
