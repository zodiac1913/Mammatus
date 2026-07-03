import { Hono } from "hono";
import { db } from "../db/client";
import { authMiddleware } from "../middleware/auth";
import { adminMiddleware } from "../middleware/auth";

export const groupsRoutes = new Hono();

groupsRoutes.use("*", authMiddleware);

// List all groups
groupsRoutes.get("/", async (c) => {
  const groups = await db`
    SELECT g.id, g.name, g.description, g.created_at,
           COUNT(gm.user_id) as member_count
    FROM groups g
    LEFT JOIN group_members gm ON gm.group_id = g.id
    GROUP BY g.id
    ORDER BY g.name ASC
  `;
  return c.json({ groups });
});

// Create group (admin only)
groupsRoutes.post("/", adminMiddleware, async (c) => {
  const user = c.get("user");
  const { name, description } = await c.req.json();

  if (!name) return c.json({ error: "Group name required" }, 400);

  try {
    const [group] = await db`
      INSERT INTO groups (name, description, created_by)
      VALUES (${name}, ${description || null}, ${user.sub})
      RETURNING id, name, description, created_at
    `;
    return c.json({ group }, 201);
  } catch (err: any) {
    if (err.code === '23505') return c.json({ error: "Group name already exists" }, 409);
    throw err;
  }
});

// Get group members
groupsRoutes.get("/:id/members", async (c) => {
  const groupId = c.req.param("id");
  const members = await db`
    SELECT u.id, u.username, u.email, gm.added_at
    FROM group_members gm
    JOIN users u ON u.id = gm.user_id
    WHERE gm.group_id = ${groupId}
    ORDER BY u.username ASC
  `;
  return c.json({ members });
});

// Add member to group (admin only)
groupsRoutes.post("/:id/members", adminMiddleware, async (c) => {
  const groupId = c.req.param("id");
  const { username } = await c.req.json();

  if (!username) return c.json({ error: "username required" }, 400);

  const users = await db`SELECT id FROM users WHERE LOWER(username) = LOWER(${username})`;
  if (users.length === 0) return c.json({ error: "User not found" }, 404);

  try {
    await db`INSERT INTO group_members (group_id, user_id) VALUES (${groupId}, ${users[0].id})`;
    return c.json({ added: true });
  } catch (err: any) {
    if (err.code === '23505') return c.json({ error: "Already a member" }, 409);
    throw err;
  }
});

// Remove member from group (admin only)
groupsRoutes.delete("/:id/members/:userId", adminMiddleware, async (c) => {
  const groupId = c.req.param("id");
  const userId = c.req.param("userId");
  await db`DELETE FROM group_members WHERE group_id = ${groupId} AND user_id = ${userId}`;
  return c.json({ removed: true });
});

// Delete group (admin only)
groupsRoutes.delete("/:id", adminMiddleware, async (c) => {
  const groupId = c.req.param("id");
  await db`DELETE FROM groups WHERE id = ${groupId}`;
  return c.json({ deleted: true });
});

// Get shares for a group
groupsRoutes.get("/:id/shares", async (c) => {
  const groupId = c.req.param("id");
  const shares = await db`
    SELECT fs.id as share_id, fs.permission, f.name as file_name, f.is_directory
    FROM file_shares fs
    JOIN files f ON f.id = fs.file_id
    WHERE fs.shared_with_group_id = ${groupId}
    ORDER BY f.name ASC
  `;
  return c.json({ shares });
});
