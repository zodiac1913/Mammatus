import { Hono } from "hono";
import { db } from "../db/client";
import { authMiddleware } from "../middleware/auth";
import { storageReadFile } from "../storage/ffi";
import crypto from "crypto";
import { contentDisposition } from "../utils/http";

export const syncRoutes = new Hono();

syncRoutes.use("*", authMiddleware);

// Get full file tree with hashes for sync comparison
// Client calls this to know what's on the server
syncRoutes.get("/state", async (c) => {
  const user = c.get("user");

  const files = await db`
    SELECT id, name, path, mime_type, size, is_directory, parent_id, updated_at
    FROM files
    WHERE user_id = ${user.sub}
    ORDER BY path ASC
  `;

  return c.json({ files, server_time: new Date().toISOString() });
});

// Get hash for a specific file (for conflict detection)
syncRoutes.get("/hash/:id", async (c) => {
  const user = c.get("user");
  const fileId = c.req.param("id");

  const files = await db`
    SELECT path FROM files WHERE id = ${fileId} AND user_id = ${user.sub} AND is_directory = false
  `;

  if (files.length === 0) return c.json({ error: "Not found" }, 404);

  const content = storageReadFile(user.sub, files[0].path);
  if (!content) return c.json({ error: "File not on disk" }, 404);

  const hash = crypto.createHash("sha256").update(content).digest("hex");
  return c.json({ hash, size: content.length });
});

// Get changes since a timestamp (for incremental sync)
syncRoutes.get("/changes", async (c) => {
  const user = c.get("user");
  const since = c.req.query("since");

  if (!since) {
    return c.json({ error: "since query parameter required (ISO timestamp)" }, 400);
  }

  const files = await db`
    SELECT id, name, path, mime_type, size, is_directory, parent_id, updated_at
    FROM files
    WHERE user_id = ${user.sub} AND updated_at > ${since}
    ORDER BY updated_at ASC
  `;

  return c.json({ files, server_time: new Date().toISOString() });
});

// Batch hash check — client sends paths, server returns hashes
// Used for efficient delta sync
syncRoutes.post("/check", async (c) => {
  const user = c.get("user");
  const { paths } = await c.req.json();

  if (!paths || !Array.isArray(paths)) {
    return c.json({ error: "paths array required" }, 400);
  }

  const results: Record<string, { id: string; size: number; updated_at: string } | null> = {};

  for (const filePath of paths) {
    const files = await db`
      SELECT id, size, updated_at FROM files
      WHERE user_id = ${user.sub} AND path = ${filePath} AND is_directory = false
    `;
    results[filePath] = files.length > 0 ? { id: files[0].id, size: Number(files[0].size), updated_at: files[0].updated_at } : null;
  }

  return c.json({ results });
});

// Download file by path (for sync client convenience)
syncRoutes.get("/download", async (c) => {
  const user = c.get("user");
  const filePath = c.req.query("path");

  if (!filePath) return c.json({ error: "path query required" }, 400);

  const files = await db`
    SELECT name, path, mime_type FROM files
    WHERE user_id = ${user.sub} AND path = ${filePath} AND is_directory = false
  `;

  if (files.length === 0) return c.json({ error: "Not found" }, 404);

  const content = storageReadFile(user.sub, files[0].path);
  if (!content) return c.json({ error: "File not on disk" }, 404);

  return new Response(content, {
    headers: {
      "Content-Type": files[0].mime_type,
      "Content-Disposition": contentDisposition("attachment", files[0].name),
    },
  });
});

// Notify server of a deleted file (sync client tells server to delete)
syncRoutes.post("/delete", async (c) => {
  const user = c.get("user");
  const { path: filePath } = await c.req.json();

  if (!filePath) return c.json({ error: "path required" }, 400);

  const files = await db`
    SELECT id, is_directory FROM files
    WHERE user_id = ${user.sub} AND path = ${filePath}
  `;

  if (files.length === 0) return c.json({ error: "Not found" }, 404);

  // Import delete helpers
  const { storageDeleteFile, storageDeleteDir } = await import("../storage/ffi");

  if (files[0].is_directory) {
    storageDeleteDir(user.sub, filePath);
  } else {
    storageDeleteFile(user.sub, filePath);
  }

  await db`DELETE FROM files WHERE id = ${files[0].id}`;
  return c.json({ deleted: true });
});
