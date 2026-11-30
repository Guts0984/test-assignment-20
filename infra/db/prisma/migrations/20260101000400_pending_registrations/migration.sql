-- A registration waiting for its address to be proven. No user exists until the mailed token comes back.
CREATE TABLE "pending_registrations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "pending_registrations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "pending_registrations_token_hash_key" ON "pending_registrations"("token_hash");
CREATE INDEX "pending_registrations_email_idx" ON "pending_registrations"("email");
CREATE INDEX "pending_registrations_expires_at_idx" ON "pending_registrations"("expires_at");
ALTER TABLE pending_registrations ADD CONSTRAINT pending_registrations_email_lower CHECK (email = lower(email));

-- Deleting a page must never delete another page: a child of a purged page moves to the top level instead.
ALTER TABLE pages DROP CONSTRAINT pages_parent_fk;
ALTER TABLE pages ADD CONSTRAINT pages_parent_fk FOREIGN KEY (parent_id) REFERENCES pages(id) ON DELETE SET NULL;
-- Trashing used to take other people's pages along: give those back to their owners.
UPDATE pages c SET trashed_at = NULL, trashed_root_id = NULL, parent_id = NULL
  FROM pages r WHERE r.id = c.trashed_root_id AND c.owner_id <> r.owner_id;
