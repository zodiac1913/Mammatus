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

  // OnlyOffice document editing sessions (not WOPI - just tracking)
  await db`
    CREATE TABLE IF NOT EXISTS edit_sessions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      file_id UUID NOT NULL REFERENCES files(id),
      user_id UUID NOT NULL REFERENCES users(id),
      doc_key TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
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
