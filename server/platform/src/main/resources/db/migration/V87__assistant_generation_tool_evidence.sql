-- No backfill: old attempts cannot prove ordered tool use. The execution row owns
-- the binding/lease, and its generation lock serializes authorized tool calls.
ALTER TABLE assistant_generation_executions ADD COLUMN context_digest CHAR(64) NULL;
ALTER TABLE assistant_generation_executions ADD COLUMN created_draft_id VARCHAR(36) NULL;
ALTER TABLE assistant_generation_executions ADD COLUMN readback_digest CHAR(64) NULL;
ALTER TABLE assistant_generation_executions ADD COLUMN readback_revision INT NULL;
ALTER TABLE assistant_generation_executions ADD CONSTRAINT chk_execution_tool_chain CHECK (
    (created_draft_id IS NULL OR context_digest IS NOT NULL) AND
    ((readback_digest IS NULL AND readback_revision IS NULL) OR
     (created_draft_id IS NOT NULL AND readback_digest IS NOT NULL AND readback_revision IS NOT NULL AND readback_revision = 1))
);
