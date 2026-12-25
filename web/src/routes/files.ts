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
import { logAudit } from "../utils/audit";
import { contentDisposition, itemNameError } from "../utils/http";

export const filesRoutes = new Hono();

// All file routes require authentication
filesRoutes.use("*", authMiddleware);

// List files in a directory
filesRoutes.get("/", async (c) => {
  const user = c.get("user");
  const parentId = c.req.query("parent_id") || null;
  const recent = c.req.query("recent");
  const foldersOnly = c.req.query("folders_only");

  // Folders only mode: return user's own + shared editable directories for move/copy picker
  if (foldersOnly) {
    const ownFolders = await db`
      SELECT DISTINCT id, name, path, is_directory, parent_id FROM files
      WHERE user_id = ${user.sub} AND is_directory = true
      ORDER BY path ASC
    `;

    const sharedFolders = await db`
      WITH RECURSIVE shared_trees AS (
        SELECT f.id, f.name, f.path, f.is_directory, f.parent_id
        FROM files f
        JOIN file_shares fs ON fs.file_id = f.id
        WHERE (fs.shared_with_id = ${user.sub}
          OR fs.shared_with_group_id IN (SELECT group_id FROM group_members WHERE user_id = ${user.sub}))
          AND fs.permission = 'edit'
          AND (fs.expires_at IS NULL OR fs.expires_at > now())
          AND f.is_directory = true
        UNION ALL
        SELECT f2.id, f2.name, f2.path, f2.is_directory, f2.parent_id
        FROM files f2
        JOIN shared_trees st ON f2.parent_id = st.id
        WHERE f2.is_directory = true
      )
      SELECT DISTINCT id, name, path, is_directory, parent_id FROM shared_trees
      ORDER BY path ASC
    `;

    const allFolders = [...ownFolders, ...sharedFolders];
    // Deduplicate
    const seen = new Set();
    const unique = allFolders.filter(f => {
      if (seen.has(f.id)) return false;
      seen.add(f.id);
      return true;
    });

    return c.json({ files: unique });
  }

  // Recent files mode: return last 10 modified files across all directories
  if (recent) {
    const files = await db`
      SELECT id, name, path, mime_type, size, is_directory, parent_id, created_at, updated_at
      FROM files
      WHERE user_id = ${user.sub} AND is_directory = false
      ORDER BY updated_at DESC
      LIMIT 10
    `;
    return c.json({ files });
  }

  let files;
  if (parentId) {
    // Check if this is the user's own folder OR a shared folder
    const ownFolder = await db`SELECT id FROM files WHERE id = ${parentId} AND user_id = ${user.sub}`;
    
    if (ownFolder.length > 0) {
      // Own folder — normal listing
      files = await db`
        SELECT id, name, path, mime_type, size, is_directory, parent_id, created_at, updated_at, false as is_shared
        FROM files
        WHERE user_id = ${user.sub} AND parent_id = ${parentId}
        ORDER BY is_directory DESC, name ASC
      `;
    } else {
      // Check if user has share access to this folder (or a parent of it)
      const sharedAccess = await db`
        WITH RECURSIVE parent_chain AS (
          SELECT id, parent_id FROM files WHERE id = ${parentId}
          UNION ALL
          SELECT f.id, f.parent_id FROM files f JOIN parent_chain pc ON f.id = pc.parent_id
        )
        SELECT fs.id FROM file_shares fs
        JOIN parent_chain pc ON fs.file_id = pc.id
        WHERE (
          fs.shared_with_id = ${user.sub}
          OR fs.shared_with_group_id IN (SELECT group_id FROM group_members WHERE user_id = ${user.sub})
        )
        AND (fs.expires_at IS NULL OR fs.expires_at > now())
        LIMIT 1
      `;

      if (sharedAccess.length > 0) {
        // Has share access — list the folder contents
        files = await db`
          SELECT id, name, path, mime_type, size, is_directory, parent_id, created_at, updated_at, true as is_shared
          FROM files
          WHERE parent_id = ${parentId}
          ORDER BY is_directory DESC, name ASC
        `;
      } else {
        return c.json({ error: "Access denied" }, 403);
      }
    }
  } else {
    // Root level: show own files + shared files
    const ownFiles = await db`
      SELECT id, name, path, mime_type, size, is_directory, parent_id, created_at, updated_at, false as is_shared
      FROM files
      WHERE user_id = ${user.sub} AND parent_id IS NULL
      ORDER BY is_directory DESC, name ASC
    `;

    // Get files shared with this user (direct + group)
    const sharedFiles = await db`
      SELECT f.id, f.name, f.path, f.mime_type, f.size, f.is_directory, f.parent_id, f.created_at, f.updated_at, true as is_shared
      FROM file_shares fs
      JOIN files f ON f.id = fs.file_id
      WHERE (
        fs.shared_with_id = ${user.sub}
        OR fs.shared_with_group_id IN (SELECT group_id FROM group_members WHERE user_id = ${user.sub})
      )
      AND (fs.expires_at IS NULL OR fs.expires_at > now())
      ORDER BY f.is_directory DESC, f.name ASC
    `;

    files = [...ownFiles, ...sharedFiles];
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

  const nameError = itemNameError(name);
  if (nameError) {
    return c.json({ error: nameError }, 400);
  }

  // Determine path. Inside a folder the user owns, or a shared folder they can
  // edit, the new folder lives in (and belongs to) the PARENT'S OWNER.
  let dirPath = name;
  let ownerId: string = user.sub;
  if (parent_id) {
    const parent = await getEditableFolder(user.sub, parent_id);
    if (!parent) {
      // Distinguish "can see it but view-only" from "doesn't exist / no access"
      const visible = await getAccessibleItem(user.sub, parent_id);
      if (visible?.is_directory) {
        return c.json({ error: "You only have view access to this folder" }, 403);
      }
      return c.json({ error: "Parent directory not found" }, 404);
    }
    dirPath = `${parent.path}/${name}`;
    ownerId = parent.user_id;
  }

  // Create on filesystem (in the owner's storage)
  const result = storageMkdir(ownerId, dirPath);
  if (result !== 0) {
    return c.json({ error: "Failed to create directory" }, 500);
  }

  // Create metadata record
  const [dir] = await db`
    INSERT INTO files (user_id, name, path, is_directory, parent_id)
    VALUES (${ownerId}, ${name}, ${dirPath}, true, ${parent_id ?? null})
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

  const fileNameError = itemNameError(file.name);
  if (fileNameError) {
    return c.json({ error: fileNameError }, 400);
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

// Look up a file/folder the user may access: their own, or one shared with
// them (directly, via a group, or via a shared parent folder) and not expired.
// Returns the row (including the OWNER's user_id) or null.
export async function getAccessibleItem(userId: string, fileId: string) {
  const own = await db`
    SELECT id, name, path, mime_type, is_directory, user_id FROM files
    WHERE id = ${fileId} AND user_id = ${userId}
  `;
  if (own.length > 0) return own[0];

  const shared = await db`
    SELECT f.id, f.name, f.path, f.mime_type, f.is_directory, f.user_id FROM files f
    WHERE f.id = ${fileId}
    AND EXISTS (
      WITH RECURSIVE parent_chain AS (
        SELECT id, parent_id FROM files WHERE id = ${fileId}
        UNION ALL
        SELECT fi.id, fi.parent_id FROM files fi JOIN parent_chain pc ON fi.id = pc.parent_id
      )
      SELECT 1 FROM file_shares fs
      JOIN parent_chain pc ON fs.file_id = pc.id
      WHERE (
        fs.shared_with_id = ${userId}
        OR fs.shared_with_group_id IN (SELECT group_id FROM group_members WHERE user_id = ${userId})
      )
      AND (fs.expires_at IS NULL OR fs.expires_at > now())
    )
  `;
  return shared.length > 0 ? shared[0] : null;
}

// A folder the user may CREATE things in: their own, or one shared with them
// (directly, via a group, or via a shared parent folder) with 'edit' permission
// that hasn't expired. Returns the row (including the OWNER's user_id) or null.
export async function getEditableFolder(userId: string, folderId: string) {
  const own = await db`
    SELECT id, name, path, user_id FROM files
    WHERE id = ${folderId} AND user_id = ${userId} AND is_directory = true
  `;
  if (own.length > 0) return own[0];

  const shared = await db`
    SELECT f.id, f.name, f.path, f.user_id FROM files f
    WHERE f.id = ${folderId} AND f.is_directory = true
    AND EXISTS (
      WITH RECURSIVE parent_chain AS (
        SELECT id, parent_id FROM files WHERE id = ${folderId}
        UNION ALL
        SELECT fi.id, fi.parent_id FROM files fi JOIN parent_chain pc ON fi.id = pc.parent_id
      )
      SELECT 1 FROM file_shares fs
      JOIN parent_chain pc ON fs.file_id = pc.id
      WHERE (
        fs.shared_with_id = ${userId}
        OR fs.shared_with_group_id IN (SELECT group_id FROM group_members WHERE user_id = ${userId})
      )
      AND fs.permission = 'edit'
      AND (fs.expires_at IS NULL OR fs.expires_at > now())
    )
  `;
  return shared.length > 0 ? shared[0] : null;
}

// Every file (not folder) under a folder, read from the OWNER's storage.
// Callers must have already verified the requester may access this folder.
async function collectFolderFiles(
  ownerId: string,
  folder: { id: string; path: string },
): Promise<{ rel: string; content: Uint8Array }[]> {
  const rows = await db`
    WITH RECURSIVE folder_tree AS (
      SELECT id, path, is_directory FROM files
      WHERE parent_id = ${folder.id} AND user_id = ${ownerId}
      UNION ALL
      SELECT f.id, f.path, f.is_directory
      FROM files f JOIN folder_tree ft ON f.parent_id = ft.id
      WHERE f.user_id = ${ownerId}
    )
    SELECT path FROM folder_tree WHERE is_directory = false
  `;
  const out: { rel: string; content: Uint8Array }[] = [];
  for (const row of rows) {
    const content = storageReadFile(ownerId, row.path);
    if (!content) continue;
    const rel = row.path.startsWith(folder.path + "/")
      ? row.path.slice(folder.path.length + 1)
      : row.path;
    out.push({ rel, content: new Uint8Array(content) });
  }
  return out;
}

// Zip a folder (recursive) from the owner's storage.
export async function zipFolderResponse(
  ownerId: string,
  folder: { id: string; name: string; path: string },
) {
  const { zipSync } = await import("fflate");
  const zipData: Record<string, Uint8Array> = {};
  for (const { rel, content } of await collectFolderFiles(ownerId, folder)) {
    zipData[rel] = content;
  }
  return new Response(zipSync(zipData), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": contentDisposition("attachment", `${folder.name}.zip`),
    },
  });
}

// Download file (or a folder, as a zip) the user owns or has been shared
filesRoutes.get("/:id/download", async (c) => {
  const user = c.get("user");
  const fileInfo = await getAccessibleItem(user.sub, c.req.param("id"));

  if (!fileInfo) {
    return c.json({ error: "File not found" }, 404);
  }

  // Contents live in the OWNER's storage, which differs from the caller for
  // shared items
  if (fileInfo.is_directory) {
    return zipFolderResponse(fileInfo.user_id, fileInfo);
  }

  const content = storageReadFile(fileInfo.user_id, fileInfo.path);
  if (!content) {
    return c.json({ error: "File not found on disk" }, 404);
  }

  return new Response(content, {
    headers: {
      "Content-Type": fileInfo.mime_type,
      "Content-Disposition": contentDisposition("attachment", fileInfo.name),
    },
  });
});

// Download several selected items as one zip (always a zip, even for 1 item).
// Body: { ids: string[] }. Items must be the caller's own or shared with them;
// folders are included recursively under their own folder name.
filesRoutes.post("/download-zip", async (c) => {
  const user = c.get("user");
  const body = await c.req.json().catch(() => ({}));
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const ids: string[] = Array.isArray(body.ids)
    ? ([...new Set(body.ids.filter((x: unknown) => typeof x === "string" && UUID_RE.test(x)))] as string[])
    : [];
  if (ids.length === 0) return c.json({ error: "ids required" }, 400);
  if (ids.length > 500) return c.json({ error: "Too many items selected (max 500)" }, 400);

  const selected = [];
  for (const id of ids) {
    const item = await getAccessibleItem(user.sub, id);
    if (item) selected.push(item);
  }
  if (selected.length === 0) return c.json({ error: "File not found" }, 404);

  const { zipSync } = await import("fflate");
  const zipData: Record<string, Uint8Array> = {};
  // Keep entry names unique if two selected items share a name
  const addEntry = (name: string, content: Uint8Array) => {
    let entry = name;
    for (let n = 2; entry in zipData; n++) {
      const dot = name.lastIndexOf(".");
      entry = dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
    }
    zipData[entry] = content;
  };

  for (const item of selected) {
    if (!item.is_directory) {
      const content = storageReadFile(item.user_id, item.path);
      if (content) addEntry(item.name, new Uint8Array(content));
      continue;
    }
    for (const { rel, content } of await collectFolderFiles(item.user_id, item)) {
      addEntry(`${item.name}/${rel}`, content);
    }
  }

  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(zipSync(zipData), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": contentDisposition("attachment", `Mammatus-${stamp}.zip`),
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

// Get trash (purgatory)
filesRoutes.get("/trash", async (c) => {
  const user = c.get("user");
  const files = await db`
    SELECT id, name, path, mime_type, size, is_directory, original_parent_id, deleted_at
    FROM purgatory
    WHERE user_id = ${user.sub}
    ORDER BY deleted_at DESC
  `;
  return c.json({ files });
});

// Restore from purgatory
filesRoutes.post("/trash/:id/restore", async (c) => {
  const user = c.get("user");
  const fileId = c.req.param("id");

  const items = await db`
    SELECT id, name, path, mime_type, size, is_directory, original_parent_id
    FROM purgatory WHERE id = ${fileId} AND user_id = ${user.sub}
  `;
  if (items.length === 0) return c.json({ error: "Not in trash" }, 404);

  const item = items[0];

  // Check if a file with same path exists now — if so, rename restored file
  const existing = await db`SELECT id FROM files WHERE user_id = ${user.sub} AND path = ${item.path}`;
  const restoredPath = existing.length > 0 ? `${item.path}_restored_${Date.now()}` : item.path;
  const restoredName = existing.length > 0 ? `${item.name} (restored)` : item.name;

  // Move back to files table
  await db`
    INSERT INTO files (id, user_id, name, path, mime_type, size, is_directory, parent_id, created_at, updated_at)
    VALUES (${item.id}, ${user.sub}, ${restoredName}, ${restoredPath}, ${item.mime_type}, ${item.size}, ${item.is_directory}, ${item.original_parent_id}, now(), now())
    ON CONFLICT (id) DO NOTHING
  `;

  // Remove from purgatory
  await db`DELETE FROM purgatory WHERE id = ${fileId}`;

  return c.json({ restored: true });
});

// Permanently delete from purgatory
filesRoutes.delete("/trash/:id", async (c) => {
  const user = c.get("user");
  const fileId = c.req.param("id");

  // Actually delete from storage now
  const items = await db`SELECT path, is_directory FROM purgatory WHERE id = ${fileId} AND user_id = ${user.sub}`;
  if (items.length > 0) {
    if (items[0].is_directory) {
      try { storageDeleteDir(user.sub, items[0].path); } catch (e) {}
    } else {
      try { storageDeleteFile(user.sub, items[0].path); } catch (e) {}
    }
  }

  await db`DELETE FROM purgatory WHERE id = ${fileId} AND user_id = ${user.sub}`;
  return c.json({ deleted: true });
});

// Empty all purgatory
filesRoutes.post("/trash/empty", async (c) => {
  const user = c.get("user");
  const items = await db`SELECT path, is_directory FROM purgatory WHERE user_id = ${user.sub}`;

  // Delete all from storage
  for (const item of items) {
    try {
      if (item.is_directory) {
        storageDeleteDir(user.sub, item.path);
      } else {
        storageDeleteFile(user.sub, item.path);
      }
    } catch (e) {}
  }

  await db`DELETE FROM purgatory WHERE user_id = ${user.sub}`;
  return c.json({ emptied: true });
});

// Delete file or directory (moves to purgatory)
filesRoutes.delete("/:id", async (c) => {
  const user = c.get("user");
  const fileId = c.req.param("id");

  // Check own file first
  let files = await db`
    SELECT id, name, path, mime_type, size, is_directory, parent_id FROM files
    WHERE id = ${fileId} AND user_id = ${user.sub}
  `;

  // If not own file, check edit share access
  if (files.length === 0) {
    files = await db`
      SELECT f.id, f.name, f.path, f.mime_type, f.size, f.is_directory, f.parent_id FROM files f
      WHERE f.id = ${fileId}
      AND EXISTS (
        WITH RECURSIVE parent_chain AS (
          SELECT id, parent_id FROM files WHERE id = ${fileId}
          UNION ALL
          SELECT fi.id, fi.parent_id FROM files fi JOIN parent_chain pc ON fi.id = pc.parent_id
        )
        SELECT 1 FROM file_shares fs
        JOIN parent_chain pc ON fs.file_id = pc.id
        WHERE (
          fs.shared_with_id = ${user.sub}
          OR fs.shared_with_group_id IN (SELECT group_id FROM group_members WHERE user_id = ${user.sub})
        )
        AND fs.permission = 'edit'
        AND (fs.expires_at IS NULL OR fs.expires_at > now())
      )
    `;
  }

  if (files.length === 0) {
    return c.json({ error: "Not found or no permission" }, 404);
  }

  const fileInfo = files[0];

  if (fileInfo.is_directory) {
    // Recursively move all children to purgatory
    const allChildren = await db`
      WITH RECURSIVE folder_tree AS (
        SELECT id, name, path, mime_type, size, is_directory, parent_id FROM files WHERE parent_id = ${fileId}
        UNION ALL
        SELECT f.id, f.name, f.path, f.mime_type, f.size, f.is_directory, f.parent_id FROM files f JOIN folder_tree ft ON f.parent_id = ft.id
      )
      SELECT id, name, path, mime_type, size, is_directory, parent_id FROM folder_tree
    `;

    // Move children to purgatory
    for (const child of allChildren) {
      await db`
        INSERT INTO purgatory (id, user_id, name, path, mime_type, size, is_directory, original_parent_id, deleted_at)
        VALUES (${child.id}, ${user.sub}, ${child.name}, ${child.path}, ${child.mime_type}, ${child.size}, ${child.is_directory}, ${child.parent_id}, now())
        ON CONFLICT (id) DO NOTHING
      `;
    }

    // Delete children from files table
    if (allChildren.length > 0) {
      const childIds = allChildren.map((c: any) => c.id);
      await db`DELETE FROM wopi_tokens WHERE file_id = ANY(${childIds})`;
      await db`DELETE FROM file_shares WHERE file_id = ANY(${childIds})`;
      await db`DELETE FROM favorites WHERE file_id = ANY(${childIds})`;
      await db`DELETE FROM files WHERE id = ANY(${childIds})`;
    }
  }

  // Move the item itself to purgatory
  await db`
    INSERT INTO purgatory (id, user_id, name, path, mime_type, size, is_directory, original_parent_id, deleted_at)
    VALUES (${fileInfo.id}, ${user.sub}, ${fileInfo.name}, ${fileInfo.path}, ${fileInfo.mime_type}, ${fileInfo.size}, ${fileInfo.is_directory}, ${fileInfo.parent_id}, now())
    ON CONFLICT (id) DO NOTHING
  `;

  // Clean up references before removing from files
  await db`DELETE FROM wopi_tokens WHERE file_id = ${fileId}`;
  await db`DELETE FROM file_shares WHERE file_id = ${fileId}`;
  await db`DELETE FROM favorites WHERE file_id = ${fileId}`;

  // Remove from files table
  await db`DELETE FROM files WHERE id = ${fileId}`;

  await logAudit(user.sub, 'delete', fileInfo.name, fileInfo.path);

  return c.json({ success: true });
});

// Update file (rename, move)
filesRoutes.patch("/:id", async (c) => {
  const user = c.get("user");
  const fileId = c.req.param("id");
  const updates = await c.req.json();

  // Check own file first
  let files = await db`SELECT id, name, path FROM files WHERE id = ${fileId} AND user_id = ${user.sub}`;

  // If not own file, check edit share access
  if (files.length === 0) {
    files = await db`
      SELECT f.id, f.name, f.path FROM files f
      WHERE f.id = ${fileId}
      AND EXISTS (
        WITH RECURSIVE parent_chain AS (
          SELECT id, parent_id FROM files WHERE id = ${fileId}
          UNION ALL
          SELECT fi.id, fi.parent_id FROM files fi JOIN parent_chain pc ON fi.id = pc.parent_id
        )
        SELECT 1 FROM file_shares fs
        JOIN parent_chain pc ON fs.file_id = pc.id
        WHERE (
          fs.shared_with_id = ${user.sub}
          OR fs.shared_with_group_id IN (SELECT group_id FROM group_members WHERE user_id = ${user.sub})
        )
        AND fs.permission = 'edit'
        AND (fs.expires_at IS NULL OR fs.expires_at > now())
      )
    `;
  }

  if (files.length === 0) return c.json({ error: "Not found" }, 404);

  if (updates.name) {
    const renameError = itemNameError(updates.name);
    if (renameError) return c.json({ error: renameError }, 400);

    await db`UPDATE files SET name = ${updates.name}, updated_at = now() WHERE id = ${fileId}`;
    await logAudit(user.sub, 'rename', updates.name, null, `from: ${files[0].name}`);
  }

  if ('parent_id' in updates) {
    await db`UPDATE files SET parent_id = ${updates.parent_id || null}, updated_at = now() WHERE id = ${fileId}`;
    await logAudit(user.sub, 'move', files[0].name, null, `to parent: ${updates.parent_id || 'root'}`);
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
