-- The shared test clock: every process (api copies and workers) started with CLOCK_MODE=controlled follows this
-- one offset, so a test can move time everywhere at once. Empty and unused in normal operation.
CREATE TABLE test_clock (
  id smallint PRIMARY KEY CHECK (id = 1),
  offset_ms bigint NOT NULL DEFAULT 0
);
INSERT INTO test_clock (id, offset_ms) VALUES (1, 0);
