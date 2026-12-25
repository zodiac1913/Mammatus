import { Hono } from "hono";
import { db } from "../db/client";
import {
  hashPassword,
  verifyPassword,
  createToken,
} from "../utils/auth";
import { authMiddleware } from "../middleware/auth";
import { storageMkdir } from "../storage/ffi";

export const authRoutes = new Hono();

// Register - first user becomes admin
authRoutes.post("/register", async (c) => {
  const { email, username, password, initialSetup } = await c.req.json();

  if (!email || !username || !password) {
    return c.json({ error: "Email, username, and password are required" }, 400);
  }

  if (password.length < 8) {
    return c.json({ error: "Password must be at least 8 characters" }, 400);
  }

  // Validate email format
  if (!email.includes("@") || !email.includes(".")) {
    return c.json({ error: "Invalid email address" }, 400);
  }

  // Username must not look like an email
  if (username.includes("@")) {
    return c.json({ error: "Username cannot contain @" }, 400);
  }

  // Username must be alphanumeric (with dashes/underscores)
  if (!/^[a-zA-Z0-9_-]+$/.test(username)) {
    return c.json({ error: "Username can only contain letters, numbers, dashes, and underscores" }, 400);
  }

  const result = await db.begin(async (sql) => {
    // Serialize first-user checks with all user inserts, including admin-created users.
    await sql`LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE`;
    const userCount = await sql`SELECT COUNT(*) as count FROM users`;
    const isFirstUser = parseInt(userCount[0].count) === 0;

    if (!isFirstUser) {
      if (initialSetup === true) {
        return { error: "Administrator setup is already complete. Refresh the page to sign in.", status: 403 as const };
      }
      const settings = await sql`SELECT value FROM settings WHERE key = 'allow_registration'`;
      if (settings[0]?.value !== "true") {
        return { error: "Registration is currently closed", status: 403 as const };
      }
    }

    const existing = await sql`
      SELECT id FROM users WHERE email = ${email} OR username = ${username}
    `;
    if (existing.length > 0) {
      return { error: "Email or username already taken", status: 409 as const };
    }

    const passwordHash = await hashPassword(password);
    const [user] = await sql`
      INSERT INTO users (email, username, password_hash, is_admin)
      VALUES (${email}, ${username}, ${passwordHash}, ${isFirstUser})
      RETURNING id, email, username, is_admin
    `;
    return { user };
  });

  if ("error" in result) {
    return c.json({ error: result.error }, result.status);
  }
  const { user } = result;

  // Create user's root storage directory
  try {
    storageMkdir(user.id, ".");
  } catch (err) {
    console.error("Warning: failed to create user storage dir:", err);
  }

  const token = await createToken({
    sub: user.id,
    email: user.email,
    username: user.username,
    is_admin: user.is_admin,
  });

  return c.json({
    token,
    user: {
      id: user.id,
      email: user.email,
      username: user.username,
      is_admin: user.is_admin,
    },
  });
});

// Login
authRoutes.post("/login", async (c) => {
  const { email, password } = await c.req.json();

  if (!email || !password) {
    return c.json({ error: "Email/username and password are required" }, 400);
  }

  // Allow login by email OR username, case-insensitive
  const loginValue = email.trim().toLowerCase();
  const users = await db`
    SELECT id, email, username, password_hash, is_admin, is_active
    FROM users WHERE LOWER(email) = ${loginValue} OR LOWER(username) = ${loginValue}
  `;

  if (users.length === 0) {
    return c.json({ error: "Invalid credentials" }, 401);
  }

  const user = users[0];

  if (!user.is_active) {
    return c.json({ error: "Account is deactivated" }, 403);
  }

  const valid = await verifyPassword(password, user.password_hash);
  if (!valid) {
    return c.json({ error: "Invalid credentials" }, 401);
  }

  const token = await createToken({
    sub: user.id,
    email: user.email,
    username: user.username,
    is_admin: user.is_admin,
  });

  return c.json({
    token,
    user: {
      id: user.id,
      email: user.email,
      username: user.username,
      is_admin: user.is_admin,
    },
  });
});

// Get current user
authRoutes.get("/me", authMiddleware, async (c) => {
  const user = c.get("user");
  return c.json({ user });
});
