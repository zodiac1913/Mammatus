import { Hono } from "hono";
import { db } from "../db/client";
import { authMiddleware } from "../middleware/auth";
import crypto from "crypto";

export const sharesRoutes = new Hono();

// Protected routes
sharesRoutes.use("/create", authMiddleware);
sharesRoutes.use("/my", authMiddleware);
sharesRoutes.use("/shared-with-me", authMiddleware);
sharesRoutes.use("/revoke/*", authMiddleware);

// Create a share (with user or public link)
sharesRoutes.post("/create", async (c) => {
  const user = c.get("user");
  const { file_id, shared_with_username, permission, expires_in_days } = await c.req.json();

  if (!file_id) return c.json({ error: "file_id is required" }, 400);

  // Verify ownership
  const files = await db`SELECT id FROM files WHERE id = ${file_id} AND user_id = ${user.sub}`;
  if (files.length === 0) return c.json({ error: "File not found or not owned by you" }, 404);

  let sharedWithId = null;
  let shareToken = null;

  if (shared_with_username) {
    // Share with specific user
    const users = await db`SELECT id FROM users WHERE username = ${shared_with_username} AND is_active = true`;
    if (users.length === 0) return c.json({ error: "User not found" }, 404);
    sharedWithId = users[0].id;
  } else {
    // Create public share link
    shareToken = crypto.randomBytes(24).toString("hex");
  }

  const expiresAt = expires_in_days ? new Date(Date.now() + expires_in_days * 86400000) : null;

  const [share] = await db`
    INSERT INTO file_shares (file_id, owner_id, shared_with_id, share_token, permission, expires_at)
    VALUES (${file_id}, ${user.sub}, ${sharedWithId}, ${shareToken}, ${permission || "view"}, ${expiresAt})
    RETURNING id, file_id, shared_with_id, share_token, permission, expires_at, created_at
  `;

  return c.json({ share }, 201);
});

// Get shares I created
sharesRoutes.get("/my", async (c) => {
  const user = c.get("user");
  const shares = await db`
    SELECT fs.id, fs.file_id, fs.share_token, fs.permission, fs.expires_at, fs.created_at,
           f.name as file_name, u.username as shared_with
    FROM file_shares fs
    JOIN files f ON f.id = fs.file_id
    LEFT JOIN users u ON u.id = fs.shared_with_id
    WHERE fs.owner_id = ${user.sub}
    ORDER BY fs.created_at DESC
  `;
  return c.json({ shares });
});

// Get files shared with me
sharesRoutes.get("/shared-with-me", async (c) => {
  const user = c.get("user");
  const shares = await db`
    SELECT fs.id, fs.file_id, fs.permission, fs.created_at,
           f.name as file_name, f.mime_type, f.size, f.path,
           u.username as owner
    FROM file_shares fs
    JOIN files f ON f.id = fs.file_id
    JOIN users u ON u.id = fs.owner_id
    WHERE fs.shared_with_id = ${user.sub}
      AND (fs.expires_at IS NULL OR fs.expires_at > now())
    ORDER BY fs.created_at DESC
  `;
  return c.json({ shares });
});

// Revoke a share
sharesRoutes.delete("/revoke/:id", async (c) => {
  const user = c.get("user");
  const shareId = c.req.param("id");
  await db`DELETE FROM file_shares WHERE id = ${shareId} AND owner_id = ${user.sub}`;
  return c.json({ success: true });
});

// Public share access (no auth needed)
sharesRoutes.get("/public/:token", async (c) => {
  const token = c.req.param("token");
  const shares = await db`
    SELECT fs.file_id, fs.permission,
           f.name, f.path, f.mime_type, f.size, f.user_id
    FROM file_shares fs
    JOIN files f ON f.id = fs.file_id
    WHERE fs.share_token = ${token}
      AND (fs.expires_at IS NULL OR fs.expires_at > now())
  `;

  if (shares.length === 0) return c.json({ error: "Share not found or expired" }, 404);
  return c.json({ share: shares[0] });
});

// Download shared file (no auth needed for public links)
sharesRoutes.get("/public/:token/download", async (c) => {
  const token = c.req.param("token");
  const shares = await db`
    SELECT f.name, f.path, f.mime_type, f.user_id
    FROM file_shares fs
    JOIN files f ON f.id = fs.file_id
    WHERE fs.share_token = ${token}
      AND (fs.expires_at IS NULL OR fs.expires_at > now())
  `;

  if (shares.length === 0) return c.json({ error: "Share not found or expired" }, 404);

  const file = shares[0];
  const { storageReadFile } = await import("../storage/ffi");
  const content = storageReadFile(file.user_id, file.path);
  if (!content) return c.json({ error: "File not found on disk" }, 404);

  return new Response(content, {
    headers: {
      "Content-Type": file.mime_type,
      "Content-Disposition": `attachment; filename="${file.name}"`,
    },
  });
});
