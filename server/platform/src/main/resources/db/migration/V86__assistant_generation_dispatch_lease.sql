-- Phase B pre-runtime lease fencing. Phase A claims never started a worker,
-- so legacy CLAIMED rows have no external owner and are safely returned to PENDING.
ALTER TABLE assistant_generation_dispatch_intents
    ADD COLUMN lease_id VARCHAR(36) NULL;

ALTER TABLE assistant_generation_dispatch_intents
    ADD COLUMN lease_expires_at TIMESTAMP(6) NULL;

UPDATE assistant_generation_dispatch_intents
   SET status='PENDING', claim_owner=NULL, claimed_at=NULL,
       lease_id=NULL, lease_expires_at=NULL, updated_at=CURRENT_TIMESTAMP(6)
 WHERE status='CLAIMED';

ALTER TABLE assistant_generation_dispatch_intents
    ADD CONSTRAINT chk_generation_dispatch_intent_lease_id
    CHECK (lease_id IS NULL OR CHAR_LENGTH(lease_id) = 36);

CREATE INDEX idx_generation_dispatch_intent_lease_expiry
    ON assistant_generation_dispatch_intents(status, lease_expires_at);
