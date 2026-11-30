-- Constraints, partial indexes, triggers and search that Prisma cannot express.

-- ---------- foreign keys ----------
ALTER TABLE refresh_tokens ADD CONSTRAINT refresh_tokens_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE password_resets ADD CONSTRAINT password_resets_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE teams ADD CONSTRAINT teams_created_by_fk FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE team_members ADD CONSTRAINT team_members_team_fk FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE;
ALTER TABLE team_members ADD CONSTRAINT team_members_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE invitations ADD CONSTRAINT invitations_team_fk FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE;
ALTER TABLE invitations ADD CONSTRAINT invitations_invited_by_fk FOREIGN KEY (invited_by) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE pages ADD CONSTRAINT pages_team_fk FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE;
ALTER TABLE pages ADD CONSTRAINT pages_parent_fk FOREIGN KEY (parent_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE pages ADD CONSTRAINT pages_owner_fk FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE pages ADD CONSTRAINT pages_trashed_root_fk FOREIGN KEY (trashed_root_id) REFERENCES pages(id) ON DELETE SET NULL;
ALTER TABLE page_access ADD CONSTRAINT page_access_page_fk FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE page_access ADD CONSTRAINT page_access_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE page_access ADD CONSTRAINT page_access_granted_by_fk FOREIGN KEY (granted_by) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE page_access_log ADD CONSTRAINT page_access_log_page_fk FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE public_links ADD CONSTRAINT public_links_page_fk FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE public_links ADD CONSTRAINT public_links_created_by_fk FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE doc_counters ADD CONSTRAINT doc_counters_doc_fk FOREIGN KEY (doc_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE doc_updates ADD CONSTRAINT doc_updates_doc_fk FOREIGN KEY (doc_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE doc_updates ADD CONSTRAINT doc_updates_author_fk FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE doc_clients ADD CONSTRAINT doc_clients_doc_fk FOREIGN KEY (doc_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE doc_clients ADD CONSTRAINT doc_clients_user_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE doc_leases ADD CONSTRAINT doc_leases_doc_fk FOREIGN KEY (doc_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE lease_events ADD CONSTRAINT lease_events_doc_fk FOREIGN KEY (doc_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE rejected_updates ADD CONSTRAINT rejected_updates_doc_fk FOREIGN KEY (doc_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE snapshots ADD CONSTRAINT snapshots_doc_fk FOREIGN KEY (doc_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE versions ADD CONSTRAINT versions_doc_fk FOREIGN KEY (doc_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE attribution_overrides ADD CONSTRAINT attribution_overrides_doc_fk FOREIGN KEY (doc_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE protected_sections ADD CONSTRAINT protected_sections_doc_fk FOREIGN KEY (doc_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE protected_section_editors ADD CONSTRAINT protected_section_editors_section_fk FOREIGN KEY (section_id) REFERENCES protected_sections(id) ON DELETE CASCADE;
ALTER TABLE suggestions ADD CONSTRAINT suggestions_doc_fk FOREIGN KEY (doc_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE comment_threads ADD CONSTRAINT comment_threads_doc_fk FOREIGN KEY (doc_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE comments ADD CONSTRAINT comments_thread_fk FOREIGN KEY (thread_id) REFERENCES comment_threads(id) ON DELETE CASCADE;
ALTER TABLE mentions_seen ADD CONSTRAINT mentions_seen_doc_fk FOREIGN KEY (doc_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE notifications ADD CONSTRAINT notifications_recipient_fk FOREIGN KEY (recipient_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE notifications ADD CONSTRAINT notifications_doc_fk FOREIGN KEY (doc_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE email_digests ADD CONSTRAINT email_digests_recipient_fk FOREIGN KEY (recipient_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE email_digests ADD CONSTRAINT email_digests_doc_fk FOREIGN KEY (doc_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE search_docs ADD CONSTRAINT search_docs_doc_fk FOREIGN KEY (doc_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE search_docs ADD CONSTRAINT search_docs_team_fk FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE;
ALTER TABLE files ADD CONSTRAINT files_page_fk FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE exports ADD CONSTRAINT exports_page_fk FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE;

-- ---------- check constraints ----------
ALTER TABLE users ADD CONSTRAINT users_email_lower CHECK (email = lower(email));
ALTER TABLE team_members ADD CONSTRAINT team_members_role CHECK (role IN ('owner', 'member'));
ALTER TABLE pages ADD CONSTRAINT pages_not_own_parent CHECK (parent_id IS NULL OR parent_id <> id);
ALTER TABLE pages ADD CONSTRAINT pages_acl_version CHECK (acl_version >= 0);
ALTER TABLE pages ADD CONSTRAINT pages_trash_consistent CHECK ((trashed_at IS NULL) = (trashed_root_id IS NULL));
ALTER TABLE page_access ADD CONSTRAINT page_access_role CHECK (role IN ('viewer', 'commenter', 'editor'));
ALTER TABLE page_access_log ADD CONSTRAINT page_access_log_role CHECK (role IS NULL OR role IN ('viewer', 'commenter', 'editor'));
ALTER TABLE doc_counters ADD CONSTRAINT doc_counters_next_seq CHECK (next_seq >= 1);
ALTER TABLE doc_updates ADD CONSTRAINT doc_updates_seq CHECK (seq > 0);
ALTER TABLE doc_updates ADD CONSTRAINT doc_updates_kind CHECK (kind IN ('client', 'server'));
ALTER TABLE doc_updates ADD CONSTRAINT doc_updates_epoch CHECK (lease_epoch >= 0);
ALTER TABLE doc_updates ADD CONSTRAINT doc_updates_payload_size CHECK (octet_length(payload) <= 4194304);
ALTER TABLE doc_updates ADD CONSTRAINT doc_updates_yjs_client CHECK (yjs_client_id BETWEEN 1 AND 2147483647);
ALTER TABLE doc_clients ADD CONSTRAINT doc_clients_yjs_client CHECK (yjs_client_id BETWEEN 1 AND 2147483647);
ALTER TABLE doc_leases ADD CONSTRAINT doc_leases_epoch CHECK (epoch >= 0);
ALTER TABLE versions ADD CONSTRAINT versions_kind CHECK (kind IN ('auto', 'manual', 'restore'));
ALTER TABLE versions ADD CONSTRAINT versions_up_to_seq CHECK (up_to_seq >= 1);
ALTER TABLE snapshots ADD CONSTRAINT snapshots_up_to_seq CHECK (up_to_seq >= 1);
ALTER TABLE attribution_overrides ADD CONSTRAINT attribution_overrides_range CHECK (clock_to > clock_from);
ALTER TABLE suggestions ADD CONSTRAINT suggestions_state CHECK (state IN ('open', 'accepted', 'rejected'));
ALTER TABLE suggestions ADD CONSTRAINT suggestions_decided_consistent CHECK ((state = 'open') = (decided_at IS NULL));
ALTER TABLE comment_threads ADD CONSTRAINT comment_threads_state CHECK (state IN ('open', 'resolved', 'detached'));
ALTER TABLE comment_threads ADD CONSTRAINT comment_threads_detached_consistent CHECK ((state = 'detached') = (detached_at_seq IS NOT NULL));
ALTER TABLE notifications ADD CONSTRAINT notifications_kind CHECK (kind IN ('mention', 'reply', 'suggestion_decided'));
ALTER TABLE notifications ADD CONSTRAINT notifications_mention_has_id CHECK (kind <> 'mention' OR mention_id IS NOT NULL);
ALTER TABLE email_digests ADD CONSTRAINT email_digests_state CHECK (state IN ('pending', 'sending', 'sent'));
ALTER TABLE outbox ADD CONSTRAINT outbox_state CHECK (state IN ('pending', 'done', 'failed'));
ALTER TABLE outbox ADD CONSTRAINT outbox_attempts CHECK (attempts >= 0);
ALTER TABLE search_docs ADD CONSTRAINT search_docs_indexed_seq CHECK (indexed_seq >= 0);
ALTER TABLE files ADD CONSTRAINT files_mime CHECK (mime IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp'));
ALTER TABLE files ADD CONSTRAINT files_size CHECK (size > 0);
ALTER TABLE exports ADD CONSTRAINT exports_format CHECK (format IN ('md', 'pdf'));
ALTER TABLE exports ADD CONSTRAINT exports_state CHECK (state IN ('pending', 'ready', 'failed'));

-- ---------- partial / expression indexes ----------
CREATE UNIQUE INDEX invitations_open_per_email ON invitations (team_id, lower(email)) WHERE accepted_at IS NULL;
CREATE INDEX pages_children_live ON pages (team_id, parent_id) WHERE trashed_at IS NULL;
CREATE INDEX pages_trashed ON pages (trashed_at) WHERE trashed_at IS NOT NULL;
CREATE UNIQUE INDEX notifications_one_per_mention ON notifications (doc_id, mention_id, recipient_id) WHERE kind = 'mention';
CREATE UNIQUE INDEX outbox_one_pending_per_key ON outbox (kind, dedupe_key) WHERE state = 'pending';
CREATE INDEX outbox_due ON outbox (run_after) WHERE state = 'pending';
CREATE INDEX outbox_failed ON outbox (id) WHERE state = 'failed';
CREATE INDEX protected_sections_active ON protected_sections (doc_id) WHERE to_seq IS NULL;
CREATE INDEX search_docs_team ON search_docs (team_id);

-- ---------- full-text search ----------
ALTER TABLE search_docs DROP COLUMN tsv;
ALTER TABLE search_docs ADD COLUMN tsv tsvector
  GENERATED ALWAYS AS (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(body_text, ''))) STORED;
CREATE INDEX search_docs_tsv ON search_docs USING GIN (tsv);

-- ---------- the update log: fenced and append-only ----------
-- Second line of defence behind the application's lease check: a row can only be written under the
-- epoch that currently holds the lease, no matter what the writing process believes.
CREATE FUNCTION doc_updates_fence() RETURNS trigger AS $$
BEGIN
  IF NEW.lease_epoch IS DISTINCT FROM (SELECT epoch FROM doc_leases WHERE doc_id = NEW.doc_id) THEN
    RAISE EXCEPTION 'LEASE_FENCE' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER doc_updates_fence BEFORE INSERT ON doc_updates
  FOR EACH ROW EXECUTE FUNCTION doc_updates_fence();

CREATE FUNCTION doc_updates_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'doc_updates is append-only' USING ERRCODE = 'P0001';
END $$ LANGUAGE plpgsql;

CREATE TRIGGER doc_updates_no_update BEFORE UPDATE ON doc_updates
  FOR EACH ROW EXECUTE FUNCTION doc_updates_append_only();
