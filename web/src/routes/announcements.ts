import { Hono } from "hono";
import { db } from "../db/client";
import { authMiddleware } from "../middleware/auth";

export const announcementsRoutes = new Hono();

announcementsRoutes.use("*", authMiddleware);

// Check if user can post announcements (admin or in Announcers group)
async function canAnnounce(userId: string, isAdmin: boolean): Promise<boolean> {
  if (isAdmin) return true;
  const membership = await db`
    SELECT 1 FROM group_members gm
    JOIN groups g ON g.id = gm.group_id
    WHERE gm.user_id = ${userId} AND g.name = 'Announcers'
  `;
  return membership.length > 0;
}

// Get announcements for current user (unread first)
announcementsRoutes.get("/", async (c) => {
  const user = c.get("user");

  // Get announcements targeted at: all, user's groups, or specifically this user
  const announcements = await db`
    SELECT a.id, a.title, a.content, a.target_type, a.created_at,
           u.username as author,
           (ar.user_id IS NOT NULL) as is_read
    FROM announcements a
    JOIN users u ON u.id = a.author_id
    LEFT JOIN announcement_reads ar ON ar.announcement_id = a.id AND ar.user_id = ${user.sub}
    WHERE a.target_type = 'all'
       OR (a.target_type = 'user' AND a.target_id = ${user.sub})
       OR (a.target_type = 'group' AND a.target_id IN (
            SELECT group_id FROM group_members WHERE user_id = ${user.sub}
          ))
    ORDER BY a.created_at DESC
    LIMIT 20
  `;

  return c.json({ announcements });
});

// Get unread count
announcementsRoutes.get("/unread", async (c) => {
  const user = c.get("user");

  const result = await db`
    SELECT COUNT(*) as count FROM announcements a
    WHERE (a.target_type = 'all'
       OR (a.target_type = 'user' AND a.target_id = ${user.sub})
       OR (a.target_type = 'group' AND a.target_id IN (
            SELECT group_id FROM group_members WHERE user_id = ${user.sub}
          )))
    AND NOT EXISTS (
      SELECT 1 FROM announcement_reads ar
      WHERE ar.announcement_id = a.id AND ar.user_id = ${user.sub}
    )
  `;

  return c.json({ count: Number(result[0].count) });
});

// Post announcement
announcementsRoutes.post("/", async (c) => {
  const user = c.get("user");

  if (!(await canAnnounce(user.sub, user.is_admin))) {
    return c.json({ error: "You don't have permission to post announcements" }, 403);
  }

  const { title, content, target_type, target_name } = await c.req.json();

  if (!title || !content) {
    return c.json({ error: "Title and content are required" }, 400);
  }

  let targetId = null;

  if (target_type === 'user' && target_name) {
    const users = await db`SELECT id FROM users WHERE LOWER(username) = LOWER(${target_name})`;
    if (users.length === 0) return c.json({ error: "User not found" }, 404);
    targetId = users[0].id;
  } else if (target_type === 'group' && target_name) {
    const groups = await db`SELECT id FROM groups WHERE LOWER(name) = LOWER(${target_name})`;
    if (groups.length === 0) return c.json({ error: "Group not found" }, 404);
    targetId = groups[0].id;
  }

  const [announcement] = await db`
    INSERT INTO announcements (author_id, title, content, target_type, target_id)
    VALUES (${user.sub}, ${title}, ${content}, ${target_type || 'all'}, ${targetId})
    RETURNING id, title, content, target_type, created_at
  `;

  return c.json({ announcement }, 201);
});

// Mark announcement as read
announcementsRoutes.post("/:id/read", async (c) => {
  const user = c.get("user");
  const announcementId = c.req.param("id");

  await db`
    INSERT INTO announcement_reads (announcement_id, user_id)
    VALUES (${announcementId}, ${user.sub})
    ON CONFLICT DO NOTHING
  `;

  return c.json({ read: true });
});

// Delete announcement (author or admin only)
announcementsRoutes.delete("/:id", async (c) => {
  const user = c.get("user");
  const announcementId = c.req.param("id");

  if (user.is_admin) {
    await db`DELETE FROM announcements WHERE id = ${announcementId}`;
  } else {
    await db`DELETE FROM announcements WHERE id = ${announcementId} AND author_id = ${user.sub}`;
  }

  return c.json({ deleted: true });
});
