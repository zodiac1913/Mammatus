import { Hono } from "hono";
import { db } from "../db/client";
import { storageReadFile, storageWriteFile } from "../storage/ffi";
import { authMiddleware } from "../middleware/auth";
import crypto from "crypto";

export const wopiRoutes = new Hono();

// ============================================================
// Collabora WOPI Integration
//
// Flow:
// 1. Frontend requests editor URL via POST /wopi/session/:fileId
// 2. We return the Collabora iframe URL + access token
// 3. Collabora loads in an iframe, calls our WOPI endpoints:
//    - GET /wopi/files/:fileId (CheckFileInfo)
//    - GET /wopi/files/:fileId/contents (GetFile)
//    - POST /wopi/files/:fileId/contents (PutFile)
// ============================================================

const COLLABORA_URL = process.env.COLLABORA_URL || "https://localhost:9980";

// Token validation for WOPI requests (Collabora sends access_token as query param)
async function validateWopiToken(token: string, fileId: string) {
  const rows = await db`
    SELECT wt.user_id, wt.file_id, u.username, u.email
    FROM wopi_tokens wt
    JOIN users u ON u.id = wt.user_id
    WHERE wt.token = ${token}
      AND wt.file_id = ${fileId}
      AND wt.expires_at > now()
  `;
  return rows.length > 0 ? rows[0] : null;
}

// CheckFileInfo — Collabora calls this to get file metadata
wopiRoutes.get("/files/:fileId", async (c) => {
  const fileId = c.req.param("fileId");
  const token = c.req.query("access_token");

  if (!token) return c.json({ error: "Missing access token" }, 401);

  const tokenInfo = await validateWopiToken(token, fileId);
  if (!tokenInfo) return c.json({ error: "Invalid token" }, 401);

  const files = await db`
    SELECT id, name, path, mime_type, size, updated_at
    FROM files WHERE id = ${fileId}
  `;

  if (files.length === 0) return c.json({ error: "File not found" }, 404);

  const file = files[0];

  return c.json({
    BaseFileName: file.name,
    Size: Number(file.size),
    OwnerId: tokenInfo.user_id,
    UserId: tokenInfo.user_id,
    UserFriendlyName: tokenInfo.username,
    UserCanWrite: true,
    PostMessageOrigin: "*",
    LastModifiedTime: new Date(file.updated_at).toISOString(),
    EnableOwnerTermination: true,
  });
});

// GetFile — Collabora calls this to download file contents
wopiRoutes.get("/files/:fileId/contents", async (c) => {
  const fileId = c.req.param("fileId");
  const token = c.req.query("access_token");

  if (!token) return c.json({ error: "Missing access token" }, 401);

  const tokenInfo = await validateWopiToken(token, fileId);
  if (!tokenInfo) return c.json({ error: "Invalid token" }, 401);

  const files = await db`
    SELECT path, mime_type, user_id FROM files WHERE id = ${fileId}
  `;

  if (files.length === 0) return c.json({ error: "File not found" }, 404);

  const file = files[0];
  const content = storageReadFile(file.user_id, file.path);

  if (!content) return c.json({ error: "File not found on disk" }, 404);

  return new Response(content, {
    headers: { "Content-Type": file.mime_type },
  });
});

// PutFile — Collabora calls this to save file contents
wopiRoutes.post("/files/:fileId/contents", async (c) => {
  const fileId = c.req.param("fileId");
  const token = c.req.query("access_token");

  if (!token) return c.json({ error: "Missing access token" }, 401);

  const tokenInfo = await validateWopiToken(token, fileId);
  if (!tokenInfo) return c.json({ error: "Invalid token" }, 401);

  const files = await db`
    SELECT path, user_id FROM files WHERE id = ${fileId}
  `;

  if (files.length === 0) return c.json({ error: "File not found" }, 404);

  const file = files[0];
  const body = Buffer.from(await c.req.arrayBuffer());

  const result = storageWriteFile(file.user_id, file.path, body);
  if (result !== 0) return c.json({ error: "Failed to save file" }, 500);

  // Update metadata
  await db`
    UPDATE files SET size = ${body.length}, updated_at = now() WHERE id = ${fileId}
  `;

  console.log(`✅ File saved: ${file.path} (${body.length} bytes)`);
  return c.json({}, 200);
});

// ============================================================
// Create editing session (called by our frontend)
// ============================================================
wopiRoutes.post("/session/:fileId", authMiddleware, async (c) => {
  const user = c.get("user");
  const fileId = c.req.param("fileId");

  // Check own files first
  let files = await db`
    SELECT id, name, path, mime_type, size, updated_at, user_id
    FROM files WHERE id = ${fileId} AND user_id = ${user.sub}
  `;

  // If not own file, check shared access
  if (files.length === 0) {
    files = await db`
      SELECT f.id, f.name, f.path, f.mime_type, f.size, f.updated_at, f.user_id
      FROM files f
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
        AND (fs.expires_at IS NULL OR fs.expires_at > now())
      )
    `;
  }

  if (files.length === 0) return c.json({ error: "File not found" }, 404);

  const file = files[0];

  // Generate WOPI access token
  const wopiToken = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

  await db`
    INSERT INTO wopi_tokens (token, file_id, user_id, expires_at)
    VALUES (${wopiToken}, ${fileId}, ${file.user_id || user.sub}, ${expiresAt})
  `;

  // Determine the Collabora editor URL based on file type
  const ext = file.name.split(".").pop()?.toLowerCase() || "";
  let editorAction = "edit"; // default

  // Build the WOPI src URL (what Collabora will call back to)
  // Use the request's host so it works both locally and on the internet
  const host = c.req.header("x-forwarded-host") || c.req.header("host") || "localhost:3000";
  const proto = c.req.header("x-forwarded-proto") || "http";
  const wopiSrc = `${proto}://${host}/wopi/files/${fileId}`;

  // Editor URL points to Collabora via the same host (nginx routes /browser/ to Collabora)
  const editorUrl = `${proto}://${host}/browser/dist/cool.html?WOPISrc=${encodeURIComponent(wopiSrc)}&lang=en`;

  return c.json({
    editor_url: editorUrl,
    token: wopiToken,
    token_ttl: expiresAt.getTime(),
  });
});
