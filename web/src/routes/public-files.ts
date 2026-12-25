import { Hono } from "hono";
import { db } from "../db/client";
import { authMiddleware } from "../middleware/auth";
import { storageWriteFile, storageReadFile, storageMkdir, storageDeleteFile, storageDeleteDir } from "../storage/ffi";
import { contentDisposition, itemNameError } from "../utils/http";

export const publicFilesRoutes = new Hono();

// All public file routes require auth (any logged-in user can access)
publicFilesRoutes.use("*", authMiddleware);

const PUBLIC_USER_ID = "00000000-0000-0000-0000-000000000000";

// List public files
publicFilesRoutes.get("/", async (c) => {
  const parentId = c.req.query("parent_id") || null;

  let files;
  if (parentId) {
    files = await db`
      SELECT pf.id, pf.name, pf.path, pf.mime_type, pf.size, pf.is_directory, pf.parent_id,
             pf.created_at, pf.updated_at, u.username as uploaded_by
      FROM public_files pf
      JOIN users u ON u.id = pf.uploaded_by
      WHERE pf.parent_id = ${parentId}
      ORDER BY pf.is_directory DESC, pf.name ASC
    `;
  } else {
    files = await db`
      SELECT pf.id, pf.name, pf.path, pf.mime_type, pf.size, pf.is_directory, pf.parent_id,
             pf.created_at, pf.updated_at, u.username as uploaded_by
      FROM public_files pf
      JOIN users u ON u.id = pf.uploaded_by
      WHERE pf.parent_id IS NULL
      ORDER BY pf.is_directory DESC, pf.name ASC
    `;
  }

  return c.json({ files });
});

// Create directory in public
publicFilesRoutes.post("/mkdir", async (c) => {
  const user = c.get("user");
  const { name, parent_id } = await c.req.json();

  const nameError = itemNameError(name);
  if (nameError) return c.json({ error: nameError }, 400);

  let dirPath = name;
  if (parent_id) {
    const parent = await db`SELECT path FROM public_files WHERE id = ${parent_id}`;
    if (parent.length === 0) return c.json({ error: "Parent not found" }, 404);
    dirPath = `${parent[0].path}/${name}`;
  }

  storageMkdir("_public", dirPath);

  const [dir] = await db`
    INSERT INTO public_files (uploaded_by, name, path, is_directory, parent_id)
    VALUES (${user.sub}, ${name}, ${dirPath}, true, ${parent_id})
    RETURNING id, name, path, is_directory, parent_id, created_at, updated_at
  `;

  return c.json({ file: dir }, 201);
});

// Upload to public
publicFilesRoutes.post("/upload", async (c) => {
  const user = c.get("user");
  const formData = await c.req.formData();
  const file = formData.get("file") as File | null;
  const parentId = formData.get("parent_id") as string | null;

  if (!file) return c.json({ error: "No file provided" }, 400);
  const fileNameError = itemNameError(file.name);
  if (fileNameError) return c.json({ error: fileNameError }, 400);

  let filePath = file.name;
  if (parentId) {
    const parent = await db`SELECT path FROM public_files WHERE id = ${parentId}`;
    if (parent.length === 0) return c.json({ error: "Parent not found" }, 404);
    filePath = `${parent[0].path}/${file.name}`;
  }

  const content = Buffer.from(await file.arrayBuffer());
  storageWriteFile("_public", filePath, content);

  const [record] = await db`
    INSERT INTO public_files (uploaded_by, name, path, mime_type, size, is_directory, parent_id)
    VALUES (${user.sub}, ${file.name}, ${filePath}, ${file.type || "application/octet-stream"}, ${content.length}, false, ${parentId})
    ON CONFLICT (path) DO UPDATE
    SET size = ${content.length}, mime_type = ${file.type || "application/octet-stream"}, updated_at = now(), uploaded_by = ${user.sub}
    RETURNING id, name, path, mime_type, size, is_directory, parent_id, created_at, updated_at
  `;

  return c.json({ file: record }, 201);
});

// Download from public (a folder downloads as a zip of everything under it)
publicFilesRoutes.get("/:id/download", async (c) => {
  const fileId = c.req.param("id");
  const files = await db`
    SELECT id, name, path, mime_type, is_directory FROM public_files WHERE id = ${fileId}
  `;
  if (files.length === 0) return c.json({ error: "Not found" }, 404);

  const fileInfo = files[0];

  if (fileInfo.is_directory) {
    const { zipSync } = await import("fflate");
    const rows = await db`
      WITH RECURSIVE folder_tree AS (
        SELECT id, path, is_directory FROM public_files WHERE parent_id = ${fileInfo.id}
        UNION ALL
        SELECT pf.id, pf.path, pf.is_directory
        FROM public_files pf JOIN folder_tree ft ON pf.parent_id = ft.id
      )
      SELECT path FROM folder_tree WHERE is_directory = false
    `;
    const zipData: Record<string, Uint8Array> = {};
    for (const row of rows) {
      const content = storageReadFile("_public", row.path);
      if (!content) continue;
      const rel = row.path.startsWith(fileInfo.path + "/")
        ? row.path.slice(fileInfo.path.length + 1)
        : row.path;
      zipData[rel] = new Uint8Array(content);
    }
    return new Response(zipSync(zipData), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": contentDisposition("attachment", `${fileInfo.name}.zip`),
      },
    });
  }

  const content = storageReadFile("_public", fileInfo.path);
  if (!content) return c.json({ error: "File not found on disk" }, 404);

  return new Response(content, {
    headers: {
      "Content-Type": fileInfo.mime_type,
      "Content-Disposition": contentDisposition("attachment", fileInfo.name),
    },
  });
});

// Delete from public (any logged-in user can delete)
publicFilesRoutes.delete("/:id", async (c) => {
  const fileId = c.req.param("id");
  const files = await db`SELECT path, is_directory FROM public_files WHERE id = ${fileId}`;
  if (files.length === 0) return c.json({ error: "Not found" }, 404);

  const fileInfo = files[0];
  if (fileInfo.is_directory) {
    const children = await db`SELECT id FROM public_files WHERE parent_id = ${fileId} LIMIT 1`;
    if (children.length > 0) return c.json({ error: "Directory not empty" }, 400);
    storageDeleteDir("_public", fileInfo.path);
  } else {
    storageDeleteFile("_public", fileInfo.path);
  }

  await db`DELETE FROM public_files WHERE id = ${fileId}`;
  return c.json({ success: true });
});
