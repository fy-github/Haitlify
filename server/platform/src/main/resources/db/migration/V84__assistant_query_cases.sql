-- First controlled read-only query slice: task mode and safe structured MCP projection.
ALTER TABLE assistant_conversation_messages ADD COLUMN task_mode VARCHAR(64) NULL;
ALTER TABLE assistant_conversation_messages ADD COLUMN tool_result_json TEXT NULL;
