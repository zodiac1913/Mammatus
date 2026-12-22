import { Hono } from "hono";
import { db } from "../db/client";
import { authMiddleware } from "../middleware/auth";

export const chatRoutes = new Hono();

chatRoutes.use("*", authMiddleware);

// Get last 50 messages with username
chatRoutes.get("/messages", async (c) => {
  const messages = await db`
    SELECT m.id, m.content, m.created_at, u.username
    FROM messages m
    JOIN users u ON u.id = m.user_id
    ORDER BY m.created_at DESC
    LIMIT 50
  `;

  // Return in chronological order (oldest first)
  return c.json({ messages: messages.reverse() });
});

// Post a message
chatRoutes.post("/messages", async (c) => {
  const user = c.get("user");
  const { content } = await c.req.json();

  if (!content || !content.trim()) {
    return c.json({ error: "Message content is required" }, 400);
  }

  const [message] = await db`
    INSERT INTO messages (user_id, content)
    VALUES (${user.sub}, ${content.trim()})
    RETURNING id, content, created_at
  `;

  return c.json({ message }, 201);
});

// Get users who sent a message in last 5 minutes
chatRoutes.get("/online", async (c) => {
  const users = await db`
    SELECT DISTINCT u.id, u.username
    FROM messages m
    JOIN users u ON u.id = m.user_id
    WHERE m.created_at > now() - interval '5 minutes'
  `;

  return c.json({ users });
});
