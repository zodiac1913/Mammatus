import { Hono } from "hono";
import { db } from "../db/client";
import { authMiddleware } from "../middleware/auth";
import {
  storageMkdir,
  storageWriteFile,
  storageReadFile,
  storageDeleteFile,
  storageDeleteDir,
  storageExists,
} from "../storage/ffi";

export const filesRoutes = new Hono();

// All file routes require authentication
filesRoutes.use("*", authMiddleware);

// List files in a directory
filesRoutes.get("/", async (c) => {
  const user = c.get("user");
  const parentId = c.req.query("parent_id") || null;
  const recent = c.req.query("recent");
  const foldersOnly = c.req.query("folders_only");

  // Folders only mode: return all directories for move/copy picker
  if (foldersOnly) {
    const files = await db`
      SELECT id, name, path, is_directory, parent_id FROM files
      WHERE user_id = ${user.sub} AND is_directory = true AND is_trashed = false
      ORDER BY name ASC
    `;
    return c.json({ files });
  }

  // Recent files mode: return last 10 modified files across all directories
  if (recent) {
    const files = await db`
      SELECT id, name, path, mime_type, size, is_directory, parent_id, created_at, updated_at
      FROM files
      WHERE user_id = ${user.sub} AND is_directory = false AND is_trashed = false
      ORDER BY updated_at DESC
      LIMIT 10
    `;
    return c.json({ files });
  }

  let files;
  if (parentId) {
    files = await db`
      SELECT id, name, path, mime_type, size, is_directory, parent_id, created_at, updated_at
      FROM files
      WHERE user_id = ${user.sub} AND parent_id = ${parentId} AND is_trashed = false
      ORDER BY is_directory DESC, name ASC
    `;
  } else {
    files = await db`
      SELECT id, name, path, mime_type, size, is_directory, parent_id, created_at, updated_at
      FROM files
      WHERE user_id = ${user.sub} AND parent_id IS NULL AND is_trashed = false
      ORDER BY is_directory DESC, name ASC
    `;
  }

  // Calculate folder sizes
  const filesWithSizes = await Promise.all(files.map(async (f: any) => {
    if (f.is_directory) {
      const sizeResult = await db`
        WITH RECURSIVE folder_tree AS (
          SELECT id FROM files WHERE parent_id = ${f.id}
          UNION ALL
          SELECT f2.id FROM files f2 JOIN folder_tree ft ON f2.parent_id = ft.id
        )
        SELECT COALESCE(SUM(size), 0) as total
        FROM files WHERE id IN (SELECT id FROM folder_tree) AND is_directory = false
      `;
      return { ...f, folder_size: sizeResult[0]?.total || 0 };
    }
    return f;
  }));

  return c.json({ files: filesWithSizes });
});

// Create directory
filesRoutes.post("/mkdir", async (c) => {
  const user = c.get("user");
  const { name, parent_id } = await c.req.json();

  if (!name) {
    return c.json({ error: "Directory name is required" }, 400);
  }

  // Determine path
  let dirPath = name;
  if (parent_id) {
    const parent = await db`SELECT path FROM files WHERE id = ${parent_id} AND user_id = ${user.sub}`;
    if (parent.length === 0) {
      return c.json({ error: "Parent directory not found" }, 404);
    }
    dirPath = `${parent[0].path}/${name}`;
  }

  // Create on filesystem
  const result = storageMkdir(user.sub, dirPath);
  if (result !== 0) {
    return c.json({ error: "Failed to create directory" }, 500);
  }

  // Create metadata record
  const [dir] = await db`
    INSERT INTO files (user_id, name, path, is_directory, parent_id)
    VALUES (${user.sub}, ${name}, ${dirPath}, true, ${parent_id})
    RETURNING id, name, path, is_directory, parent_id, created_at, updated_at
  `;

  return c.json({ file: dir }, 201);
});

// Upload file
filesRoutes.post("/upload", async (c) => {
  const user = c.get("user");

  const formData = await c.req.formData();
  const file = formData.get("file") as File | null;
  const parentId = formData.get("parent_id") as string | null;

  if (!file) {
    return c.json({ error: "No file provided" }, 400);
  }

  // Check upload size limit
  const profiles = await db`SELECT max_upload_bytes FROM user_profiles WHERE user_id = ${user.sub}`;
  const maxBytes = profiles.length > 0 ? Number(profiles[0].max_upload_bytes) : 1073741824; // default 1GB
  if (file.size > maxBytes) {
    const maxMB = Math.round(maxBytes / 1048576);
    return c.json({ error: `File too large. Your limit is ${maxMB}MB` }, 413);
  }

  // Determine path
  let filePath = file.name;
  if (parentId) {
    const parent = await db`SELECT path FROM files WHERE id = ${parentId} AND user_id = ${user.sub}`;
    if (parent.length === 0) {
      return c.json({ error: "Parent directory not found" }, 404);
    }
    filePath = `${parent[0].path}/${file.name}`;
  }

  // Write to storage
  const content = Buffer.from(await file.arrayBuffer());
  const result = storageWriteFile(user.sub, filePath, content);
  if (result !== 0) {
    return c.json({ error: "Failed to write file" }, 500);
  }

  // Upsert metadata
  const [record] = await db`
    INSERT INTO files (user_id, name, path, mime_type, size, is_directory, parent_id)
    VALUES (${user.sub}, ${file.name}, ${filePath}, ${file.type || "application/octet-stream"}, ${content.length}, false, ${parentId})
    ON CONFLICT (user_id, path) DO UPDATE
    SET size = ${content.length}, mime_type = ${file.type || "application/octet-stream"}, updated_at = now()
    RETURNING id, name, path, mime_type, size, is_directory, parent_id, created_at, updated_at
  `;

  return c.json({ file: record }, 201);
});

// Download file
filesRoutes.get("/:id/download", async (c) => {
  const user = c.get("user");
  const fileId = c.req.param("id");

  const files = await db`
    SELECT name, path, mime_type FROM files
    WHERE id = ${fileId} AND user_id = ${user.sub} AND is_directory = false
  `;

  if (files.length === 0) {
    return c.json({ error: "File not found" }, 404);
  }

  const fileInfo = files[0];
  const content = storageReadFile(user.sub, fileInfo.path);

  if (!content) {
    return c.json({ error: "File not found on disk" }, 404);
  }

  return new Response(content, {
    headers: {
      "Content-Type": fileInfo.mime_type,
      "Content-Disposition": `attachment; filename="${fileInfo.name}"`,
    },
  });
});

// Add/remove favorite
filesRoutes.post("/favorite", async (c) => {
  const user = c.get("user");
  const { file_id } = await c.req.json();
  if (!file_id) return c.json({ error: "file_id required" }, 400);

  // Toggle: if already favorited, remove it
  const existing = await db`SELECT id FROM favorites WHERE user_id = ${user.sub} AND file_id = ${file_id}`;
  if (existing.length > 0) {
    await db`DELETE FROM favorites WHERE user_id = ${user.sub} AND file_id = ${file_id}`;
    return c.json({ favorited: false });
  } else {
    await db`INSERT INTO favorites (user_id, file_id) VALUES (${user.sub}, ${file_id})`;
    return c.json({ favorited: true });
  }
});

// Get trash
filesRoutes.get("/trash", async (c) => {
  const user = c.get("user");
  const files = await db`
    SELECT t.id, t.file_id, t.deleted_at, f.name, f.path, f.size, f.is_directory
    FROM trash t
    JOIN files f ON f.id = t.file_id
    WHERE t.user_id = ${user.sub}
    ORDER BY t.deleted_at DESC
  `;
  return c.json({ files });
});

// Restore from trash
filesRoutes.post("/trash/:id/restore", async (c) => {
  const user = c.get("user");
  const fileId = c.req.param("id");
  
  const trashItems = await db`
    SELECT t.original_parent_id FROM trash t WHERE t.file_id = ${fileId} AND t.user_id = ${user.sub}
  `;
  if (trashItems.length === 0) return c.json({ error: "Not in trash" }, 404);

  await db`UPDATE files SET is_trashed = false WHERE id = ${fileId} AND user_id = ${user.sub}`;
  await db`DELETE FROM trash WHERE file_id = ${fileId} AND user_id = ${user.sub}`;
  return c.json({ restored: true });
});

// Permanently delete from trash
filesRoutes.delete("/trash/:id", async (c) => {
  const user = c.get("user");
  const fileId = c.req.param("id");
  
  await db`DELETE FROM trash WHERE file_id = ${fileId} AND user_id = ${user.sub}`;
  await db`DELETE FROM files WHERE id = ${fileId} AND user_id = ${user.sub}`;
  return c.json({ deleted: true });
});

// Empty all trash
filesRoutes.post("/trash/empty", async (c) => {
  const user = c.get("user");
  const trashFiles = await db`SELECT file_id FROM trash WHERE user_id = ${user.sub}`;
  
  if (trashFiles.length > 0) {
    const ids = trashFiles.map((t: any) => t.file_id);
    await db`DELETE FROM trash WHERE user_id = ${user.sub}`;
    await db`DELETE FROM files WHERE id = ANY(${ids}) AND user_id = ${user.sub}`;
  }
  return c.json({ emptied: true });
});

// Delete file or directory (soft delete - moves to trash)
filesRoutes.delete("/:id", async (c) => {
  const user = c.get("user");
  const fileId = c.req.param("id");

  const files = await db`
    SELECT id, path, is_directory FROM files
    WHERE id = ${fileId} AND user_id = ${user.sub}
  `;

  if (files.length === 0) {
    return c.json({ error: "Not found" }, 404);
  }

  const fileInfo = files[0];

  if (fileInfo.is_directory) {
    // Recursively delete all children from DB and storage
    const allChildren = await db`
      WITH RECURSIVE folder_tree AS (
        SELECT id, path, is_directory FROM files WHERE parent_id = ${fileId}
        UNION ALL
        SELECT f.id, f.path, f.is_directory FROM files f JOIN folder_tree ft ON f.parent_id = ft.id
      )
      SELECT id, path, is_directory FROM folder_tree
    `;

    // Delete files from storage (files first, then dirs in reverse)
    const childFiles = allChildren.filter((c: any) => !c.is_directory);
    const childDirs = allChildren.filter((c: any) => c.is_directory);

    for (const child of childFiles) {
      storageDeleteFile(user.sub, child.path);
    }
    // Delete dirs deepest first (reverse order)
    for (const child of childDirs.reverse()) {
      try { storageDeleteDir(user.sub, child.path); } catch (e) {}
    }

    // Delete all children from DB
    if (allChildren.length > 0) {
      const childIds = allChildren.map((c: any) => c.id);
      await db`DELETE FROM files WHERE id = ANY(${childIds})`;
    }

    // Delete the folder itself from storage and DB
    try { storageDeleteDir(user.sub, fileInfo.path); } catch (e) {}
  } else {
    storageDeleteFile(user.sub, fileInfo.path);
  }

  await db`UPDATE files SET is_trashed = true WHERE id = ${fileId}`;
  const parentInfo = await db`SELECT parent_id FROM files WHERE id = ${fileId}`;
  await db`
    INSERT INTO trash (user_id, file_id, original_parent_id)
    VALUES (${user.sub}, ${fileId}, ${parentInfo.length > 0 ? parentInfo[0].parent_id : null})
    ON CONFLICT DO NOTHING
  `;
  return c.json({ success: true });
});

// Update file (rename, move)
filesRoutes.patch("/:id", async (c) => {
  const user = c.get("user");
  const fileId = c.req.param("id");
  const updates = await c.req.json();

  const files = await db`SELECT id, name, path FROM files WHERE id = ${fileId} AND user_id = ${user.sub}`;
  if (files.length === 0) return c.json({ error: "Not found" }, 404);

  if (updates.name) {
    await db`UPDATE files SET name = ${updates.name}, updated_at = now() WHERE id = ${fileId}`;
  }

  if ('parent_id' in updates) {
    await db`UPDATE files SET parent_id = ${updates.parent_id || null}, updated_at = now() WHERE id = ${fileId}`;
  }

  const [updated] = await db`SELECT id, name, path, parent_id, updated_at FROM files WHERE id = ${fileId}`;
  return c.json({ file: updated });
});

// Get file info (for WOPI integration)
filesRoutes.get("/:id", async (c) => {
  const user = c.get("user");
  const fileId = c.req.param("id");

  const files = await db`
    SELECT id, name, path, mime_type, size, is_directory, parent_id, created_at, updated_at
    FROM files
    WHERE id = ${fileId} AND user_id = ${user.sub}
  `;

  if (files.length === 0) {
    return c.json({ error: "Not found" }, 404);
  }

  return c.json({ file: files[0] });
});
