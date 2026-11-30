-- Set when the same job is requested while it is already running: what it read may be older than the new request.
ALTER TABLE outbox ADD COLUMN requested_again BOOLEAN NOT NULL DEFAULT false;
