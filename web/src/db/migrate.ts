import { db } from "./client";

export async function runMigrations() {
  console.log("Running database migrations...");

  await db`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email TEXT UNIQUE NOT NULL,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      is_admin BOOLEAN NOT NULL DEFAULT false,
      is_active BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;

  await db`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;

  await db`
    INSERT INTO settings (key, value)
    VALUES ('allow_registration', 'false')
    ON CONFLICT (key) DO NOTHING
  `;

  await db`
    CREATE TABLE IF NOT EXISTS files (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id),
      name TEXT NOT NULL,
      path TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      size BIGINT NOT NULL DEFAULT 0,
      is_directory BOOLEAN NOT NULL DEFAULT false,
      parent_id UUID REFERENCES files(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(user_id, path)
    )
  `;

  await db`
    CREATE INDEX IF NOT EXISTS idx_files_user_id ON files(user_id)
  `;

  await db`
    CREATE INDEX IF NOT EXISTS idx_files_parent_id ON files(parent_id)
  `;

  // WOPI access tokens for Collabora
  await db`
    CREATE TABLE IF NOT EXISTS wopi_tokens (
      token TEXT PRIMARY KEY,
      file_id UUID NOT NULL REFERENCES files(id),
      user_id UUID NOT NULL REFERENCES users(id),
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;

  // User profiles for settings (zip code, avatar, etc.)
  await db`
    CREATE TABLE IF NOT EXISTS user_profiles (
      user_id UUID PRIMARY KEY REFERENCES users(id),
      avatar_url TEXT,
      zip_code TEXT,
      timezone TEXT,
      max_upload_bytes BIGINT NOT NULL DEFAULT 1073741824,
      storage_quota_bytes BIGINT NOT NULL DEFAULT 5368709120,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;

  // Add columns if they don't exist (migration for existing installs)
  await db`
    ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS max_upload_bytes BIGINT NOT NULL DEFAULT 1073741824
  `;
  await db`
    ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS storage_quota_bytes BIGINT NOT NULL DEFAULT 5368709120
  `;

  await db`
    ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS google_calendar TEXT
  `;

  // Chat messages
  await db`
    CREATE TABLE IF NOT EXISTS messages (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id),
      content TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;

  await db`
    CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at DESC)
  `;

  // File shares
  await db`
    CREATE TABLE IF NOT EXISTS file_shares (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      owner_id UUID NOT NULL REFERENCES users(id),
      shared_with_id UUID REFERENCES users(id),
      share_token TEXT UNIQUE,
      permission TEXT NOT NULL DEFAULT 'view',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at TIMESTAMPTZ
    )
  `;

  await db`
    CREATE INDEX IF NOT EXISTS idx_file_shares_file_id ON file_shares(file_id)
  `;

  await db`
    CREATE INDEX IF NOT EXISTS idx_file_shares_shared_with ON file_shares(shared_with_id)
  `;

  await db`
    CREATE INDEX IF NOT EXISTS idx_file_shares_token ON file_shares(share_token)
  `;

  // Prevent duplicate user shares
  await db`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_file_shares_unique_user
    ON file_shares(file_id, shared_with_id) WHERE shared_with_id IS NOT NULL
  `;

  // Groups
  await db`
    CREATE TABLE IF NOT EXISTS groups (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name TEXT NOT NULL UNIQUE,
      description TEXT,
      created_by UUID NOT NULL REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;

  await db`
    CREATE TABLE IF NOT EXISTS group_members (
      group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (group_id, user_id)
    )
  `;

  // Add group sharing to file_shares
  await db`
    ALTER TABLE file_shares ADD COLUMN IF NOT EXISTS shared_with_group_id UUID REFERENCES groups(id) ON DELETE CASCADE
  `;

  // Prevent duplicate group shares
  await db`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_file_shares_unique_group
    ON file_shares(file_id, shared_with_group_id) WHERE shared_with_group_id IS NOT NULL
  `;

  // Public folder storage (shared across all users)
  await db`
    CREATE TABLE IF NOT EXISTS public_files (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      uploaded_by UUID NOT NULL REFERENCES users(id),
      name TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
      mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      size BIGINT NOT NULL DEFAULT 0,
      is_directory BOOLEAN NOT NULL DEFAULT false,
      parent_id UUID REFERENCES public_files(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;

  await db`
    CREATE INDEX IF NOT EXISTS idx_public_files_parent ON public_files(parent_id)
  `;

  // Favorites
  await db`
    CREATE TABLE IF NOT EXISTS favorites (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id),
      file_id UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(user_id, file_id)
    )
  `;

  // Purgatory - holds deleted files separately from main table
  await db`
    CREATE TABLE IF NOT EXISTS purgatory (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES users(id),
      name TEXT NOT NULL,
      path TEXT NOT NULL,
      mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      size BIGINT NOT NULL DEFAULT 0,
      is_directory BOOLEAN NOT NULL DEFAULT false,
      original_parent_id UUID,
      deleted_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;

  await db`
    CREATE INDEX IF NOT EXISTS idx_purgatory_user ON purgatory(user_id)
  `;

  // Remove old trash system if it exists
  await db`DROP TABLE IF EXISTS trash CASCADE`;
  await db`ALTER TABLE files DROP COLUMN IF EXISTS is_trashed`;

  // Audit log
  await db`
    CREATE TABLE IF NOT EXISTS audit_log (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id),
      action TEXT NOT NULL,
      file_path TEXT,
      file_name TEXT,
      details TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;

  await db`
    CREATE INDEX IF NOT EXISTS idx_audit_log_created ON audit_log(created_at DESC)
  `;

  await db`
    CREATE INDEX IF NOT EXISTS idx_audit_log_user ON audit_log(user_id)
  `;

  // Announcements
  await db`
    CREATE TABLE IF NOT EXISTS announcements (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      author_id UUID NOT NULL REFERENCES users(id),
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      target_type TEXT NOT NULL DEFAULT 'all',
      target_id UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `;

  await db`
    CREATE INDEX IF NOT EXISTS idx_announcements_created ON announcements(created_at DESC)
  `;

  // Track which users have dismissed/read announcements
  await db`
    CREATE TABLE IF NOT EXISTS announcement_reads (
      announcement_id UUID NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id),
      read_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (announcement_id, user_id)
    )
  `;

  // Create default Announcers group if not exists
  await db`
    INSERT INTO groups (name, description, created_by)
    SELECT 'Announcers', 'Users who can post announcements', (SELECT id FROM users WHERE is_admin = true LIMIT 1)
    WHERE NOT EXISTS (SELECT 1 FROM groups WHERE name = 'Announcers')
    AND EXISTS (SELECT 1 FROM users WHERE is_admin = true)
  `;

  console.log("Migrations complete.");
}

// Allow running directly
if (import.meta.main) {
  runMigrations()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
