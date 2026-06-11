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

  let files;
  if (parentId) {
    files = await db`
      SELECT id, name, path, mime_type, size, is_directory, parent_id, created_at, updated_at
      FROM files
      WHERE user_id = ${user.sub} AND parent_id = ${parentId}
      ORDER BY is_directory DESC, name ASC
    `;
  } else {
    files = await db`
      SELECT id, name, path, mime_type, size, is_directory, parent_id, created_at, updated_at
      FROM files
      WHERE user_id = ${user.sub} AND parent_id IS NULL
      ORDER BY is_directory DESC, name ASC
    `;
  }

  return c.json({ files });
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

// Delete file or directory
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
    // Check for children
    const children = await db`SELECT id FROM files WHERE parent_id = ${fileId} LIMIT 1`;
    if (children.length > 0) {
      return c.json({ error: "Directory is not empty" }, 400);
    }
    storageDeleteDir(user.sub, fileInfo.path);
  } else {
    storageDeleteFile(user.sub, fileInfo.path);
  }

  await db`DELETE FROM files WHERE id = ${fileId}`;
  return c.json({ success: true });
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
