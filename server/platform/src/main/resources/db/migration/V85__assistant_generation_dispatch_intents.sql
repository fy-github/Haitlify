-- Transactional dispatch intent. The row is durable work to be claimed by a
-- future worker dispatcher; it is not a worker claim, binding, grant or success.
CREATE TABLE assistant_generation_dispatch_intents (
    generation_id VARCHAR(36) NOT NULL PRIMARY KEY,
    actor_id BIGINT NOT NULL,
    project_id BIGINT NOT NULL,
    tenant_id BIGINT NOT NULL,
    task_type VARCHAR(64) NOT NULL,
    target_revision VARCHAR(128) NOT NULL,
    status VARCHAR(32) NOT NULL,
    claim_owner VARCHAR(128) NULL,
    claimed_at TIMESTAMP(6) NULL,
    created_at TIMESTAMP(6) NOT NULL,
    updated_at TIMESTAMP(6) NOT NULL,
    CONSTRAINT fk_generation_dispatch_intent_generation
        FOREIGN KEY (generation_id) REFERENCES assistant_generations(id),
    CONSTRAINT chk_generation_dispatch_intent_task CHECK (task_type = 'web_case_generation'),
    CONSTRAINT chk_generation_dispatch_intent_status CHECK (status IN ('PENDING', 'CLAIMED', 'RUNNING', 'COMPLETED', 'FAILED', 'UNKNOWN'))
);
CREATE INDEX idx_generation_dispatch_intent_pending
    ON assistant_generation_dispatch_intents(status, created_at);
