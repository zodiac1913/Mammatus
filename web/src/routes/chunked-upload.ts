import { Hono } from "hono";
import { db } from "../db/client";
import { authMiddleware } from "../middleware/auth";
import fs from "fs";
import path from "path";
import { storageWriteFile, storageMkdir } from "../storage/ffi";
import { logAudit } from "../utils/audit";

export const chunkedUploadRoutes = new Hono();

chunkedUploadRoutes.use("*", authMiddleware);

const UPLOAD_TMP = "/tmp/mammatus-uploads";
fs.mkdirSync(UPLOAD_TMP, { recursive: true });

/**
 * Given a relative path like "Documents/subfolder/file.txt", ensure all
 * intermediate directories exist in both the DB and filesystem, returning
 * the parent folder's UUID for the final file.
 */
async function resolveOrCreateParents(userId: string, relativePath: string): Promise<string | null> {
  const parts = relativePath.split("/");
  if (parts.length <= 1) return null; // No parent folders needed

  const folderParts = parts.slice(0, -1); // Everything except the filename
  let parentId: string | null = null;
  let pathSoFar = "";

  for (const folderName of folderParts) {
    pathSoFar += (pathSoFar ? "/" : "") + folderName;

    // Check if this folder already exists in the DB
    const existing = await db`
      SELECT id FROM files
      WHERE user_id = ${userId} AND path = ${pathSoFar} AND is_directory = true
    `;

    if (existing.length > 0) {
      parentId = existing[0].id;
    } else {
      // Create on filesystem
      storageMkdir(userId, pathSoFar);

      // Create metadata record
      const [dir] = await db`
        INSERT INTO files (user_id, name, path, is_directory, parent_id)
        VALUES (${userId}, ${folderName}, ${pathSoFar}, true, ${parentId})
        ON CONFLICT (user_id, path) DO UPDATE SET updated_at = now()
        RETURNING id
      `;
      parentId = dir.id;
    }
  }

  return parentId;
}

// Single endpoint — receives chunks via headers
chunkedUploadRoutes.post("/", async (c) => {
  const user = c.get("user");
  const filename = c.req.header("x-file-name");
  const uploadSource = c.req.header("x-upload-source");
  const chunkIndex = Number(c.req.header("x-chunk-index"));
  const totalChunks = Number(c.req.header("x-total-chunks"));
  const parentId = c.req.header("x-parent-id") || null;
  const relativePath = c.req.header("x-relative-path") || null;
  const mimeType = c.req.header("x-mime-type") || "application/octet-stream";
  const totalSize = Number(c.req.header("x-total-size") || 0);

  if (!filename || isNaN(chunkIndex) || isNaN(totalChunks)) {
    return c.json({ error: "Missing x-file-name, x-chunk-index, or x-total-chunks headers" }, 400);
  }

  // Sanitize filename — strip problematic characters
  const sanitizedFilename = filename
    .replace(/[<>:"/\\|?*]/g, '') // Remove filesystem-unsafe chars
    .replace(/[''`]/g, '')        // Remove quotes that break JS
    .replace(/\s+/g, ' ')         // Collapse whitespace
    .trim();

  // "", "." and ".." are never valid file names (".." would escape the folder)
  if (!sanitizedFilename || sanitizedFilename === "." || sanitizedFilename === "..") {
    return c.json({ error: "Invalid file name" }, 400);
  }

  // Check upload size limit on first chunk
  if (chunkIndex === 0 && totalSize > 0) {
    // Check if uploading to a shared folder — verify edit permission
    if (parentId) {
      const ownFolder = await db`SELECT id FROM files WHERE id = ${parentId} AND user_id = ${user.sub}`;
      if (ownFolder.length === 0) {
        // Not own folder — check share permission
        const shareAccess = await db`
          WITH RECURSIVE parent_chain AS (
            SELECT id, parent_id FROM files WHERE id = ${parentId}
            UNION ALL
            SELECT f.id, f.parent_id FROM files f JOIN parent_chain pc ON f.id = pc.parent_id
          )
          SELECT fs.permission FROM file_shares fs
          JOIN parent_chain pc ON fs.file_id = pc.id
          WHERE (
            fs.shared_with_id = ${user.sub}
            OR fs.shared_with_group_id IN (SELECT group_id FROM group_members WHERE user_id = ${user.sub})
          )
          AND (fs.expires_at IS NULL OR fs.expires_at > now())
          LIMIT 1
        `;
        if (shareAccess.length === 0) {
          return c.json({ error: "Access denied" }, 403);
        }
        if (shareAccess[0].permission !== 'edit') {
          return c.json({ error: "You only have view access to this folder" }, 403);
        }
      }
    }

    const profiles = await db`SELECT max_upload_bytes, storage_quota_bytes FROM user_profiles WHERE user_id = ${user.sub}`;
    const maxBytes = profiles.length > 0 ? Number(profiles[0].max_upload_bytes) : 10737418240;
    const quotaBytes = profiles.length > 0 ? Number(profiles[0].storage_quota_bytes) : 5368709120;

    if (totalSize > maxBytes && !user.is_admin) {
      const maxMB = Math.round(maxBytes / 1048576);
      return c.json({ error: `File too large. Your limit is ${maxMB}MB per file` }, 413);
    }

    // Check quota (admins skip)
    if (!user.is_admin) {
      const usage = await db`SELECT COALESCE(SUM(size), 0) as used FROM files WHERE user_id = ${user.sub} AND is_directory = false`;
      const usedBytes = Number(usage[0].used);
      if (usedBytes + totalSize > quotaBytes) {
        const freeGB = ((quotaBytes - usedBytes) / 1073741824).toFixed(1);
        return c.json({ error: `Not enough space. You have ${freeGB}GB free` }, 413);
      }
    }
  }

  const chunk = Buffer.from(await c.req.arrayBuffer());
  const tmpFile = path.join(UPLOAD_TMP, `${user.sub}_${sanitizedFilename}`);

  // First chunk creates, rest append
  if (chunkIndex === 0) {
    fs.writeFileSync(tmpFile, chunk);
  } else {
    fs.appendFileSync(tmpFile, chunk);
  }

  // Last chunk — finalize
  if (chunkIndex + 1 === totalChunks) {
    const content = fs.readFileSync(tmpFile);

    // Determine storage path and file owner
    let filePath = sanitizedFilename;
    let fileOwnerId = user.sub;
    let resolvedParentId: string | null = parentId;

    if (parentId) {
      // Explicit parent_id provided (web UI uploads)
      let parent = await db`SELECT path, user_id FROM files WHERE id = ${parentId} AND user_id = ${user.sub}`;
      if (parent.length === 0) {
        // Not own folder - check if shared
        parent = await db`SELECT path, user_id FROM files WHERE id = ${parentId}`;
      }
      if (parent.length > 0) {
        filePath = `${parent[0].path}/${sanitizedFilename}`;
        fileOwnerId = parent[0].user_id; // File belongs to folder owner
      }
    } else if (relativePath && relativePath.includes("/")) {
      // Lightning sync: x-relative-path header provides full path like "Documents/sub/file.txt"
      // Sanitize each segment of the path
      const pathParts = relativePath.split("/").map(seg =>
        seg.replace(/[<>:"|?*]/g, '').replace(/[''`]/g, '').replace(/\s+/g, ' ').trim()
      ).filter(seg => seg.length > 0 && seg !== "." && seg !== "..");

      if (pathParts.length > 1) {
        // Resolve/create parent folders and get the final parent_id
        const sanitizedRelPath = pathParts.join("/");
        resolvedParentId = await resolveOrCreateParents(user.sub, sanitizedRelPath);
        filePath = sanitizedRelPath;
      }
    } else if (!parentId && !relativePath && uploadSource !== "web") {
      // GUARD: No parent_id and no relative path with folders.
      // This is an old Lightning client trying to dump files at root.
      // Block it — write to disk only, do NOT create a root-level DB record.
      const writeResult = storageWriteFile(fileOwnerId, sanitizedFilename, content);
      fs.unlinkSync(tmpFile);
      if (writeResult !== 0) {
        return c.json({ error: "Failed to save file" }, 500);
      }
      return c.json({
        file: { name: sanitizedFilename, path: sanitizedFilename, size: content.length },
        complete: true,
        warning: "File saved but not indexed. Update Lightning to fix folder sync."
      }, 201);
    }

    // Write to storage using the folder owner's storage space
    const result = storageWriteFile(fileOwnerId, filePath, content);
    if (result !== 0) {
      fs.unlinkSync(tmpFile);
      return c.json({ error: "Failed to save file" }, 500);
    }

    // Upsert file metadata — owned by folder owner
    const [record] = await db`
      INSERT INTO files (user_id, name, path, mime_type, size, is_directory, parent_id)
      VALUES (${fileOwnerId}, ${sanitizedFilename}, ${filePath}, ${mimeType}, ${content.length}, false, ${resolvedParentId})
      ON CONFLICT (user_id, path) DO UPDATE
      SET size = ${content.length}, mime_type = ${mimeType}, updated_at = now()
      RETURNING id, name, path, mime_type, size, is_directory, parent_id, created_at, updated_at
    `;

    // Audit log
    await logAudit(user.sub, 'upload', sanitizedFilename, filePath);

    // Cleanup
    fs.unlinkSync(tmpFile);

    return c.json({ file: record, complete: true }, 201);
  }

  return c.json({ chunk: chunkIndex, received: true });
});
