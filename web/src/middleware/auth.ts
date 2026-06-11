import { Context, Next } from "hono";
import { verifyToken, JWTPayload } from "../utils/auth";

// Extend Hono context to include user
declare module "hono" {
  interface ContextVariableMap {
    user: JWTPayload;
  }
}

export async function authMiddleware(c: Context, next: Next) {
  const authHeader = c.req.header("Authorization");

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const token = authHeader.slice(7);
  const payload = await verifyToken(token);

  if (!payload) {
    return c.json({ error: "Invalid or expired token" }, 401);
  }

  c.set("user", payload);
  await next();
}

export async function adminMiddleware(c: Context, next: Next) {
  const user = c.get("user");
  if (!user?.is_admin) {
    return c.json({ error: "Admin access required" }, 403);
  }
  await next();
}
