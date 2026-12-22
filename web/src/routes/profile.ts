import { Hono } from "hono";
import { db } from "../db/client";
import { authMiddleware } from "../middleware/auth";

export const profileRoutes = new Hono();

profileRoutes.use("*", authMiddleware);

// Get current user's profile
profileRoutes.get("/", async (c) => {
  const user = c.get("user");

  const profiles = await db`
    SELECT zip_code, avatar_url, timezone, max_upload_bytes, storage_quota_bytes, google_calendar
    FROM user_profiles
    WHERE user_id = ${user.sub}
  `;

  const profile = profiles.length > 0 ? profiles[0] : {
    zip_code: null, avatar_url: null, timezone: null,
    max_upload_bytes: 1073741824, storage_quota_bytes: 5368709120, google_calendar: null
  };

  return c.json({ profile });
});

// Get storage usage
profileRoutes.get("/storage", async (c) => {
  const user = c.get("user");

  const usage = await db`
    SELECT COALESCE(SUM(size), 0) as used_bytes
    FROM files WHERE user_id = ${user.sub} AND is_directory = false
  `;

  const profiles = await db`
    SELECT storage_quota_bytes FROM user_profiles WHERE user_id = ${user.sub}
  `;

  const quotaBytes = user.is_admin ? 0 : (profiles.length > 0 ? Number(profiles[0].storage_quota_bytes) : 5368709120);
  const usedBytes = Number(usage[0].used_bytes);

  return c.json({
    used_bytes: usedBytes,
    quota_bytes: quotaBytes,
    unlimited: user.is_admin,
    percent_used: quotaBytes > 0 ? Math.round((usedBytes / quotaBytes) * 100) : 0,
  });
});

// Update current user's profile
profileRoutes.put("/", async (c) => {
  const user = c.get("user");
  const body = await c.req.json();
  const { zip_code, avatar_url, google_calendar } = body;

  const profiles = await db`
    SELECT user_id FROM user_profiles WHERE user_id = ${user.sub}
  `;

  if (profiles.length === 0) {
    const [profile] = await db`
      INSERT INTO user_profiles (user_id, zip_code, avatar_url, google_calendar, updated_at)
      VALUES (${user.sub}, ${zip_code || null}, ${avatar_url || null}, ${google_calendar || null}, now())
      RETURNING zip_code, avatar_url, timezone, google_calendar
    `;
    return c.json({ profile });
  } else {
    const [profile] = await db`
      UPDATE user_profiles
      SET zip_code = COALESCE(${zip_code !== undefined ? zip_code : null}, zip_code),
          avatar_url = COALESCE(${avatar_url !== undefined ? avatar_url : null}, avatar_url),
          google_calendar = COALESCE(${google_calendar !== undefined ? google_calendar : null}, google_calendar),
          updated_at = now()
      WHERE user_id = ${user.sub}
      RETURNING zip_code, avatar_url, timezone, google_calendar
    `;
    return c.json({ profile });
  }
});
