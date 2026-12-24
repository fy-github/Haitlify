-- An authorization attempt is NOT a result. Even if JDBC implicitly commits a
-- rejected attempt during connection reset, V84 history remains unchanged.
ALTER TABLE assistant_conversation_messages
    ADD COLUMN query_attempt_id VARCHAR(36) NULL;