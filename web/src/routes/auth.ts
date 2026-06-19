import { Hono } from "hono";
import { db } from "../db/client";
import {
  hashPassword,
  verifyPassword,
  createToken,
  getSetting,
} from "../utils/auth";
import { authMiddleware } from "../middleware/auth";
import { storageMkdir } from "../storage/ffi";

export const authRoutes = new Hono();

// Register - first user becomes admin
authRoutes.post("/register", async (c) => {
  const { email, username, password } = await c.req.json();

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

  // Check if this is the first user
  const userCount = await db`SELECT COUNT(*) as count FROM users`;
  const isFirstUser = parseInt(userCount[0].count) === 0;

  // If not first user, check if registration is allowed
  if (!isFirstUser) {
    const allowReg = await getSetting("allow_registration");
    if (allowReg !== "true") {
      return c.json({ error: "Registration is currently closed" }, 403);
    }
  }

  // Check for existing user
  const existing = await db`
    SELECT id FROM users WHERE email = ${email} OR username = ${username}
  `;
  if (existing.length > 0) {
    return c.json({ error: "Email or username already taken" }, 409);
  }

  const passwordHash = await hashPassword(password);

  const [user] = await db`
    INSERT INTO users (email, username, password_hash, is_admin)
    VALUES (${email}, ${username}, ${passwordHash}, ${isFirstUser})
    RETURNING id, email, username, is_admin
  `;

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
