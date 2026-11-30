-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "is_service_admin" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "family_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_resets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "password_resets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "teams" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "teams_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "team_members" (
    "team_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "team_members_pkey" PRIMARY KEY ("team_id","user_id")
);

-- CreateTable
CREATE TABLE "invitations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "team_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "invited_by" UUID NOT NULL,
    "accepted_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pages" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "team_id" UUID NOT NULL,
    "parent_id" UUID,
    "owner_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "trashed_at" TIMESTAMPTZ(3),
    "trashed_root_id" UUID,
    "direct_edit_banned" BOOLEAN NOT NULL DEFAULT false,
    "acl_version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "page_access" (
    "page_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "granted_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "page_access_pkey" PRIMARY KEY ("page_id","user_id")
);

-- CreateTable
CREATE TABLE "page_access_log" (
    "page_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" TEXT,
    "acl_version" INTEGER NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "page_access_log_pkey" PRIMARY KEY ("page_id","acl_version","user_id")
);

-- CreateTable
CREATE TABLE "public_links" (
    "token_hash" TEXT NOT NULL,
    "page_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "public_links_pkey" PRIMARY KEY ("token_hash")
);

-- CreateTable
CREATE TABLE "doc_counters" (
    "doc_id" UUID NOT NULL,
    "next_seq" INTEGER NOT NULL,

    CONSTRAINT "doc_counters_pkey" PRIMARY KEY ("doc_id")
);

-- CreateTable
CREATE TABLE "doc_updates" (
    "doc_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "client_id" UUID NOT NULL,
    "client_update_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "yjs_client_id" INTEGER NOT NULL,
    "lease_epoch" INTEGER NOT NULL,
    "acl_version" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "doc_updates_pkey" PRIMARY KEY ("doc_id","seq")
);

-- CreateTable
CREATE TABLE "doc_clients" (
    "yjs_client_id" INTEGER NOT NULL,
    "doc_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "tab_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "doc_clients_pkey" PRIMARY KEY ("yjs_client_id")
);

-- CreateTable
CREATE TABLE "doc_leases" (
    "doc_id" UUID NOT NULL,
    "holder" TEXT,
    "holder_addr" TEXT,
    "epoch" INTEGER NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "handoff_to" TEXT,

    CONSTRAINT "doc_leases_pkey" PRIMARY KEY ("doc_id")
);

-- CreateTable
CREATE TABLE "lease_events" (
    "id" SERIAL NOT NULL,
    "doc_id" UUID NOT NULL,
    "from_holder" TEXT,
    "to_holder" TEXT,
    "epoch" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "start_seq" INTEGER NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lease_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "api_instances" (
    "id" TEXT NOT NULL,
    "addr" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "heartbeat_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "api_instances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rejected_updates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "doc_id" UUID NOT NULL,
    "client_id" UUID NOT NULL,
    "client_update_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "details" JSONB,
    "at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "rejected_updates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "snapshots" (
    "doc_id" UUID NOT NULL,
    "up_to_seq" INTEGER NOT NULL,
    "state" BYTEA NOT NULL,
    "authorship" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "snapshots_pkey" PRIMARY KEY ("doc_id","up_to_seq")
);

-- CreateTable
CREATE TABLE "versions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "doc_id" UUID NOT NULL,
    "up_to_seq" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "label" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attribution_overrides" (
    "doc_id" UUID NOT NULL,
    "client_id" INTEGER NOT NULL,
    "clock_from" INTEGER NOT NULL,
    "clock_to" INTEGER NOT NULL,
    "author_id" UUID NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL,
    "source_seq" INTEGER NOT NULL,

    CONSTRAINT "attribution_overrides_pkey" PRIMARY KEY ("doc_id","client_id","clock_from")
);

-- CreateTable
CREATE TABLE "protected_sections" (
    "id" UUID NOT NULL,
    "doc_id" UUID NOT NULL,
    "created_by" UUID NOT NULL,
    "from_seq" INTEGER NOT NULL,
    "to_seq" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "protected_sections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "protected_section_editors" (
    "section_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,

    CONSTRAINT "protected_section_editors_pkey" PRIMARY KEY ("section_id","user_id")
);

-- CreateTable
CREATE TABLE "suggestions" (
    "id" UUID NOT NULL,
    "doc_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "state" TEXT NOT NULL,
    "decided_by" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decided_seq" INTEGER,
    "created_seq" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "suggestions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "comment_threads" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "doc_id" UUID NOT NULL,
    "state" TEXT NOT NULL,
    "anchor_start" BYTEA NOT NULL,
    "anchor_end" BYTEA NOT NULL,
    "quote" TEXT NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "resolved_by" UUID,
    "detached_at_seq" INTEGER,

    CONSTRAINT "comment_threads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "comments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "thread_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mentions_seen" (
    "doc_id" UUID NOT NULL,
    "mention_id" TEXT NOT NULL,
    "recipient_id" UUID NOT NULL,
    "first_seq" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "mentions_seen_pkey" PRIMARY KEY ("doc_id","mention_id","recipient_id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "recipient_id" UUID NOT NULL,
    "doc_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "mention_id" TEXT,
    "dedupe_key" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "read_at" TIMESTAMPTZ(3),
    "emailed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_digests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "recipient_id" UUID NOT NULL,
    "doc_id" UUID NOT NULL,
    "window_start" TIMESTAMPTZ(3) NOT NULL,
    "state" TEXT NOT NULL,
    "sent_at" TIMESTAMPTZ(3),

    CONSTRAINT "email_digests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox" (
    "id" SERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "state" TEXT NOT NULL,
    "run_after" TIMESTAMPTZ(3) NOT NULL,
    "claimed_until" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "search_docs" (
    "doc_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "body_text" TEXT NOT NULL,
    "tsv" tsvector NOT NULL,
    "indexed_seq" INTEGER NOT NULL,

    CONSTRAINT "search_docs_pkey" PRIMARY KEY ("doc_id")
);

-- CreateTable
CREATE TABLE "files" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "page_id" UUID NOT NULL,
    "object_key" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "uploaded_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "exports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "page_id" UUID NOT NULL,
    "requested_by" UUID NOT NULL,
    "format" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "file_key" TEXT,
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "exports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "refresh_tokens_family_id_idx" ON "refresh_tokens"("family_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "password_resets_token_hash_key" ON "password_resets"("token_hash");

-- CreateIndex
CREATE INDEX "team_members_user_id_idx" ON "team_members"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "invitations_token_hash_key" ON "invitations"("token_hash");

-- CreateIndex
CREATE INDEX "pages_team_id_parent_id_idx" ON "pages"("team_id", "parent_id");

-- CreateIndex
CREATE INDEX "pages_owner_id_idx" ON "pages"("owner_id");

-- CreateIndex
CREATE INDEX "page_access_user_id_idx" ON "page_access"("user_id");

-- CreateIndex
CREATE INDEX "public_links_page_id_idx" ON "public_links"("page_id");

-- CreateIndex
CREATE INDEX "doc_updates_doc_id_author_id_idx" ON "doc_updates"("doc_id", "author_id");

-- CreateIndex
CREATE UNIQUE INDEX "doc_updates_doc_id_client_id_client_update_id_key" ON "doc_updates"("doc_id", "client_id", "client_update_id");

-- CreateIndex
CREATE INDEX "doc_clients_doc_id_user_id_idx" ON "doc_clients"("doc_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "doc_clients_doc_id_user_id_tab_id_key" ON "doc_clients"("doc_id", "user_id", "tab_id");

-- CreateIndex
CREATE INDEX "doc_leases_expires_at_idx" ON "doc_leases"("expires_at");

-- CreateIndex
CREATE INDEX "lease_events_doc_id_at_idx" ON "lease_events"("doc_id", "at" DESC);

-- CreateIndex
CREATE INDEX "api_instances_heartbeat_at_idx" ON "api_instances"("heartbeat_at");

-- CreateIndex
CREATE INDEX "rejected_updates_at_idx" ON "rejected_updates"("at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "rejected_updates_doc_id_client_id_client_update_id_key" ON "rejected_updates"("doc_id", "client_id", "client_update_id");

-- CreateIndex
CREATE UNIQUE INDEX "versions_doc_id_up_to_seq_key" ON "versions"("doc_id", "up_to_seq");

-- CreateIndex
CREATE INDEX "protected_sections_doc_id_idx" ON "protected_sections"("doc_id");

-- CreateIndex
CREATE INDEX "suggestions_doc_id_state_idx" ON "suggestions"("doc_id", "state");

-- CreateIndex
CREATE INDEX "comment_threads_doc_id_state_idx" ON "comment_threads"("doc_id", "state");

-- CreateIndex
CREATE INDEX "comments_thread_id_created_at_idx" ON "comments"("thread_id", "created_at");

-- CreateIndex
CREATE INDEX "notifications_recipient_id_created_at_idx" ON "notifications"("recipient_id", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "notifications_recipient_id_dedupe_key_key" ON "notifications"("recipient_id", "dedupe_key");

-- CreateIndex
CREATE UNIQUE INDEX "email_digests_recipient_id_doc_id_window_start_key" ON "email_digests"("recipient_id", "doc_id", "window_start");

-- CreateIndex
CREATE INDEX "files_page_id_idx" ON "files"("page_id");

-- CreateIndex
CREATE UNIQUE INDEX "files_object_key_key" ON "files"("object_key");

-- CreateIndex
CREATE INDEX "exports_page_id_idx" ON "exports"("page_id");

