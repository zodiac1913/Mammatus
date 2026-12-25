import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const testDatabaseUrl = process.env.MAMMATUS_TEST_DATABASE_URL;

test.skipIf(!testDatabaseUrl)("first-user setup is exclusive and later registration is admin-controlled", async () => {
  const databaseUrl = new URL(testDatabaseUrl!);
  if (!/^\/mammatus_test_[a-z0-9_]+$/.test(databaseUrl.pathname)) {
    throw new Error("MAMMATUS_TEST_DATABASE_URL must point to a dedicated mammatus_test_* database");
  }
  process.env.DATABASE_URL = databaseUrl.toString();
  process.env.JWT_SECRET = "integration-test-only-secret";

  const { db } = await import("../db/client");
  const { storageInit } = await import("../storage/ffi");
  const { authRoutes } = await import("./auth");
  const dataDir = await mkdtemp(join(tmpdir(), "mammatus-auth-test-"));

  try {
    expect(storageInit(dataDir)).toBe(0);
    await db`
      CREATE TABLE users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email TEXT UNIQUE NOT NULL,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        is_admin BOOLEAN NOT NULL DEFAULT false,
        is_active BOOLEAN NOT NULL DEFAULT true
      )
    `;
    await db`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`;
    await db`INSERT INTO settings (key, value) VALUES ('allow_registration', 'false')`;

    const register = (username: string, initialSetup = false) => authRoutes.request("/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, email: `${username}@example.com`, password: "test-password", initialSetup }),
    });

    const initial = await Promise.all([register("first", true), register("second", true)]);
    expect(initial.map((response) => response.status).sort()).toEqual([200, 403]);
    const users = await db`SELECT COUNT(*) AS count, COUNT(*) FILTER (WHERE is_admin) AS admins FROM users`;
    expect(Number(users[0].count)).toBe(1);
    expect(Number(users[0].admins)).toBe(1);

    expect((await register("closed")).status).toBe(403);
    await db`UPDATE settings SET value = 'true' WHERE key = 'allow_registration'`;
    expect((await register("stale_setup", true)).status).toBe(403);
    const ordinary = await register("ordinary");
    expect(ordinary.status).toBe(200);
    expect((await ordinary.json()).user.is_admin).toBe(false);
  } finally {
    await db.end();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 30000);
