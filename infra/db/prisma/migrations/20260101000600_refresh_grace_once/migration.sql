-- A used refresh token may be presented once more within the grace period (two tabs refreshing at once); never twice.
ALTER TABLE refresh_tokens ADD COLUMN grace_used_at TIMESTAMPTZ(3);
