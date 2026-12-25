import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const testDatabaseUrl = process.env.MAMMATUS_UPLOAD_TEST_DATABASE_URL;

test.skipIf(!testDatabaseUrl)("web root uploads are indexed without changing legacy Lightning handling", async () => {
  const databaseUrl = new URL(testDatabaseUrl!);
  if (!/^\/mammatus_test_[a-z0-9_]+$/.test(databaseUrl.pathname)) {
    throw new Error("MAMMATUS_UPLOAD_TEST_DATABASE_URL must point to a dedicated mammatus_test_* database");
  }
  process.env.DATABASE_URL = databaseUrl.toString();
  process.env.JWT_SECRET = "integration-test-only-secret";

  const { db } = await import("../db/client");
  const { storageInit, storageMkdir, storageReadFile } = await import("../storage/ffi");
  const { createToken } = await import("../utils/auth");
  const { chunkedUploadRoutes } = await import("./chunked-upload");
  const dataDir = await mkdtemp(join(tmpdir(), "mammatus-upload-test-"));
  const userId = crypto.randomUUID();

  try {
    expect(storageInit(dataDir)).toBe(0);
    expect(storageMkdir(userId, ".")).toBe(0);
    await db`
      CREATE TABLE files (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL, name TEXT NOT NULL, path TEXT NOT NULL,
        mime_type TEXT NOT NULL, size BIGINT NOT NULL, is_directory BOOLEAN NOT NULL,
        parent_id UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (user_id, path)
      )
    `;
    await db`CREATE TABLE audit_log (user_id UUID, action TEXT, file_name TEXT, file_path TEXT, details TEXT)`;
    const token = await createToken({ sub: userId, email: "test@example.com", username: "test", is_admin: true });

    const upload = (name: string, index: number, source?: string, relativePath?: string) => chunkedUploadRoutes.request("/", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "x-file-name": name,
        "x-chunk-index": String(index),
        "x-total-chunks": "2",
        "x-mime-type": "application/octet-stream",
        "x-total-size": "0",
        ...(source ? { "x-upload-source": source } : {}),
        ...(relativePath ? { "x-relative-path": relativePath } : {}),
      },
      body: index === 0 ? "first " : "second",
    });

    expect((await upload("installer.deb", 0, "web")).status).toBe(200);
    const response = await upload("installer.deb", 1, "web");
    expect(response.status).toBe(201);
    const result = await response.json();
    expect(result.file.parent_id).toBeNull();
    expect(result.file.id).toBeDefined();
    const records = await db`SELECT name, size FROM files WHERE user_id = ${userId}`;
    expect(records.map((record) => record.name)).toEqual(["installer.deb"]);
    expect(Number(records[0].size)).toBe(12);
    expect(storageReadFile(userId, "installer.deb")?.toString()).toBe("first second");

    expect((await upload("sync.txt", 0, undefined, "sync.txt")).status).toBe(200);
    expect((await upload("sync.txt", 1, undefined, "sync.txt")).status).toBe(201);
    expect((await db`SELECT id FROM files WHERE user_id = ${userId} AND name = 'sync.txt'`).length).toBe(1);

    expect((await upload("legacy.txt", 0)).status).toBe(200);
    const legacy = await upload("legacy.txt", 1);
    expect(legacy.status).toBe(201);
    expect((await legacy.json()).warning).toContain("not indexed");
    expect((await db`SELECT id FROM files WHERE user_id = ${userId} AND name = 'legacy.txt'`).length).toBe(0);
    expect(storageReadFile(userId, "legacy.txt")?.toString()).toBe("first second");
  } finally {
    await db.end();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 30000);
