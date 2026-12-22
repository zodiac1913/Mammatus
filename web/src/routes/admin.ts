import { Hono } from "hono";
import { db } from "../db/client";
import { authMiddleware, adminMiddleware } from "../middleware/auth";
import { getSetting, setSetting, hashPassword } from "../utils/auth";

export const adminRoutes = new Hono();

// All admin routes require auth + admin
adminRoutes.use("*", authMiddleware);
adminRoutes.use("*", adminMiddleware);

// Get all users
adminRoutes.get("/users", async (c) => {
  const users = await db`
    SELECT id, email, username, is_admin, is_active, created_at
    FROM users ORDER BY created_at DESC
  `;
  return c.json({ users });
});

// Create user (admin can always create users regardless of registration setting)
adminRoutes.post("/users", async (c) => {
  const { email, username, password, is_admin } = await c.req.json();

  if (!email || !username || !password) {
    return c.json({ error: "Email, username, and password are required" }, 400);
  }

  const passwordHash = await hashPassword(password);

  try {
    const [user] = await db`
      INSERT INTO users (email, username, password_hash, is_admin)
      VALUES (${email}, ${username}, ${passwordHash}, ${is_admin || false})
      RETURNING id, email, username, is_admin, is_active, created_at
    `;
    return c.json({ user }, 201);
  } catch (err: any) {
    if (err.code === "23505") {
      return c.json({ error: "Email or username already taken" }, 409);
    }
    throw err;
  }
});

// Update user
adminRoutes.patch("/users/:id", async (c) => {
  const userId = c.req.param("id");
  const updates = await c.req.json();

  const allowedFields = ["is_admin", "is_active"];
  const setValues: Record<string, any> = {};

  for (const field of allowedFields) {
    if (field in updates) {
      setValues[field] = updates[field];
    }
  }

  // Handle max_upload_bytes separately (stored in user_profiles)
  if ("max_upload_mb" in updates) {
    const maxBytes = Number(updates.max_upload_mb) * 1048576;
    await db`
      INSERT INTO user_profiles (user_id, max_upload_bytes, updated_at)
      VALUES (${userId}, ${maxBytes}, now())
      ON CONFLICT (user_id) DO UPDATE SET max_upload_bytes = ${maxBytes}, updated_at = now()
    `;
  }

  // Handle storage quota
  if ("storage_quota_gb" in updates) {
    const quotaBytes = Number(updates.storage_quota_gb) * 1073741824;
    await db`
      INSERT INTO user_profiles (user_id, storage_quota_bytes, updated_at)
      VALUES (${userId}, ${quotaBytes}, now())
      ON CONFLICT (user_id) DO UPDATE SET storage_quota_bytes = ${quotaBytes}, updated_at = now()
    `;
  }

  if (Object.keys(setValues).length === 0 && !("max_upload_mb" in updates) && !("storage_quota_gb" in updates)) {
    return c.json({ error: "No valid fields to update" }, 400);
  }

  // Prevent removing own admin status
  const currentUser = c.get("user");
  if (userId === currentUser.sub && "is_admin" in setValues && !setValues.is_admin) {
    return c.json({ error: "Cannot remove your own admin status" }, 400);
  }

  // Prevent deactivating or removing admin from the last active admin
  if (("is_admin" in setValues && !setValues.is_admin) || ("is_active" in setValues && !setValues.is_active)) {
    const targetUser = await db`SELECT is_admin FROM users WHERE id = ${userId}`;
    if (targetUser.length > 0 && targetUser[0].is_admin) {
      const activeAdmins = await db`SELECT COUNT(*) as count FROM users WHERE is_admin = true AND is_active = true`;
      if (parseInt(activeAdmins[0].count) <= 1) {
        return c.json({ error: "Cannot deactivate or demote the last active admin" }, 400);
      }
    }
  }

  // Build dynamic update
  if ("is_admin" in setValues && "is_active" in setValues) {
    await db`
      UPDATE users
      SET is_admin = ${setValues.is_admin}, is_active = ${setValues.is_active}, updated_at = now()
      WHERE id = ${userId}
    `;
  } else if ("is_admin" in setValues) {
    await db`
      UPDATE users SET is_admin = ${setValues.is_admin}, updated_at = now() WHERE id = ${userId}
    `;
  } else if ("is_active" in setValues) {
    await db`
      UPDATE users SET is_active = ${setValues.is_active}, updated_at = now() WHERE id = ${userId}
    `;
  }

  const [user] = await db`
    SELECT id, email, username, is_admin, is_active, created_at FROM users WHERE id = ${userId}
  `;

  return c.json({ user });
});

// Reset user password
adminRoutes.put("/users/:id/password", async (c) => {
  const userId = c.req.param("id");
  const { password } = await c.req.json();

  if (!password || password.length < 8) {
    return c.json({ error: "Password must be at least 8 characters" }, 400);
  }

  const passwordHash = await hashPassword(password);
  await db`UPDATE users SET password_hash = ${passwordHash}, updated_at = now() WHERE id = ${userId}`;

  return c.json({ success: true });
});

// Delete user
adminRoutes.delete("/users/:id", async (c) => {
  const userId = c.req.param("id");
  const currentUser = c.get("user");

  if (userId === currentUser.sub) {
    return c.json({ error: "Cannot delete your own account" }, 400);
  }

  await db`DELETE FROM users WHERE id = ${userId}`;
  return c.json({ success: true });
});

// Get settings
adminRoutes.get("/settings", async (c) => {
  const settings = await db`SELECT key, value FROM settings`;
  const result: Record<string, string> = {};
  for (const row of settings) {
    result[row.key] = row.value;
  }
  return c.json({ settings: result });
});

// Update setting
adminRoutes.put("/settings/:key", async (c) => {
  const key = c.req.param("key");
  const { value } = await c.req.json();

  const allowedSettings = ["allow_registration"];
  if (!allowedSettings.includes(key)) {
    return c.json({ error: "Unknown setting" }, 400);
  }

  await setSetting(key, value);
  return c.json({ key, value });
});
