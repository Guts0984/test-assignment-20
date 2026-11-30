-- Whoever ends a session (logout, password reset, token reuse), every api copy hears about it and cuts its live sockets.
CREATE FUNCTION notify_session_revoked() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('session_revoked', NEW.family_id::text);
  RETURN NULL;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER refresh_tokens_revoked AFTER UPDATE OF revoked_at ON refresh_tokens
  FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL) EXECUTE FUNCTION notify_session_revoked();
