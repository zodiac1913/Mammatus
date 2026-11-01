import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { authRoutes } from "./routes/auth";
import { filesRoutes } from "./routes/files";
import { wopiRoutes } from "./routes/wopi";
import { adminRoutes } from "./routes/admin";
import { profileRoutes } from "./routes/profile";
import { chatRoutes } from "./routes/chat";
import { weatherRoutes } from "./routes/weather";
import { sharesRoutes } from "./routes/shares";
import { publicFilesRoutes } from "./routes/public-files";
import { chunkedUploadRoutes } from "./routes/chunked-upload";
import { syncRoutes } from "./routes/sync";
import { groupsRoutes } from "./routes/groups";
import { announcementsRoutes } from "./routes/announcements";
import { db } from "./db/client";
import { runMigrations } from "./db/migrate";
import { storageInit } from "./storage/ffi";

const app = new Hono();

// Middleware
app.use("*", logger());
app.use("*", cors());

// Routes
app.route("/api/auth", authRoutes);
app.route("/api/admin", adminRoutes);
app.route("/wopi", wopiRoutes);

// Public file view with token in query param (for iframes, media embeds)
app.get("/api/files/:id/view", async (c) => {
  const fileId = c.req.param("id");
  const tokenParam = c.req.query("token");

  if (!tokenParam) return c.json({ error: "Unauthorized" }, 401);

  const { verifyToken } = await import("./utils/auth");
  const payload = await verifyToken(tokenParam);
  if (!payload) return c.json({ error: "Invalid token" }, 401);

  // Check own files first
  let files = await db`
    SELECT name, path, mime_type, user_id FROM files
    WHERE id = ${fileId} AND user_id = ${payload.sub} AND is_directory = false
  `;

  // If not own file, check shared access
  if (files.length === 0) {
    files = await db`
      SELECT f.name, f.path, f.mime_type, f.user_id FROM files f
      WHERE f.id = ${fileId} AND f.is_directory = false
      AND EXISTS (
        WITH RECURSIVE parent_chain AS (
          SELECT id, parent_id FROM files WHERE id = ${fileId}
          UNION ALL
          SELECT fi.id, fi.parent_id FROM files fi JOIN parent_chain pc ON fi.id = pc.parent_id
        )
        SELECT 1 FROM file_shares fs
        JOIN parent_chain pc ON fs.file_id = pc.id
        WHERE (
          fs.shared_with_id = ${payload.sub}
          OR fs.shared_with_group_id IN (SELECT group_id FROM group_members WHERE user_id = ${payload.sub})
        )
        AND (fs.expires_at IS NULL OR fs.expires_at > now())
      )
    `;
  }

  if (files.length === 0) return c.json({ error: "File not found" }, 404);

  const fileInfo = files[0];
  const { storageReadFile } = await import("./storage/ffi");
  const content = storageReadFile(fileInfo.user_id, fileInfo.path);

  if (!content) return c.json({ error: "File not found on disk" }, 404);

  return new Response(content, {
    headers: {
      "Content-Type": fileInfo.mime_type,
      "Content-Disposition": `${c.req.query("download") ? "attachment" : "inline"}; filename="${fileInfo.name}"`,
    },
  });
});

app.route("/api/files", filesRoutes);

app.route("/api/profile", profileRoutes);
app.route("/api/chat", chatRoutes);
app.route("/api/weather", weatherRoutes);
app.route("/api/shares", sharesRoutes);
app.route("/api/public", publicFilesRoutes);
app.route("/api/upload", chunkedUploadRoutes);
app.route("/api/sync", syncRoutes);
app.route("/api/groups", groupsRoutes);
app.route("/api/announcements", announcementsRoutes);

// Lightning download routes (explicit, bypasses catch-all)
app.get("/lightning-linux.tar.gz", async (c) => {
  const file = Bun.file(`${import.meta.dir}/../public/lightning-linux.tar.gz`);
  if (await file.exists()) {
    return new Response(file, {
      headers: {
        "Content-Type": "application/gzip",
        "Content-Disposition": 'attachment; filename="lightning-linux.tar.gz"',
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    });
  }
  return c.json({ error: "File not available yet" }, 404);
});

app.get("/lightning-linux-install.sh", async (c) => {
  const file = Bun.file(`${import.meta.dir}/../public/lightning-linux-install.sh`);
  if (await file.exists()) {
    return new Response(file, {
      headers: {
        "Content-Type": "application/x-sh",
        "Content-Disposition": 'attachment; filename="lightning-linux-install.sh"',
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    });
  }
  return c.json({ error: "File not available yet" }, 404);
});

app.get("/lightning-windows.zip", async (c) => {
  const file = Bun.file(`${import.meta.dir}/../public/lightning-windows.zip`);
  if (await file.exists()) {
    return new Response(file, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": 'attachment; filename="lightning-windows.zip"',
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    });
  }
  return c.json({ error: "File not available yet" }, 404);
});

app.get("/lightning.apk", async (c) => {
  const file = Bun.file(`${import.meta.dir}/../public/lightning.apk`);
  if (await file.exists()) {
    return new Response(file, {
      headers: {
        "Content-Type": "application/vnd.android.package-archive",
        "Content-Disposition": 'attachment; filename="lightning.apk"',
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    });
  }
  return c.json({ error: "File not available yet" }, 404);
});

// List background images from the assets folder (auto-detects any image dropped in)
app.get("/api/backgrounds", async (c) => {
  try {
    const fs = await import("fs");
    const assetsDir = `${import.meta.dir}/../public/assets`;
    const files = fs.readdirSync(assetsDir);
    // Only image files, exclude icons/logos used elsewhere
    const backgrounds = files
      .filter((f) => /\.(png|jpg|jpeg|webp|gif)$/i.test(f))
      .filter((f) => !/^(MammatusIcon|\.gitkeep)/i.test(f))
      .map((f) => `/assets/${f}`);
    return c.json({ backgrounds });
  } catch (e) {
    return c.json({ backgrounds: [] });
  }
});

// Health check
app.get("/health", (c) => c.json({ status: "ok" }));

// Proxy Collabora paths (for local dev without nginx)
app.all("/browser/*", (c) => proxyToCollabora(c));
app.all("/hosting/*", (c) => proxyToCollabora(c));
app.all("/cool/*", (c) => proxyToCollabora(c));

async function proxyToCollabora(c: any) {
  const path = c.req.path;
  const query = c.req.url.includes("?") ? c.req.url.split("?")[1] : "";
  const url = `http://localhost:9980${path}${query ? "?" + query : ""}`;
  try {
    const response = await fetch(url, {
      method: c.req.method,
      headers: { "Host": c.req.header("host") || "localhost" },
      body: c.req.method !== "GET" && c.req.method !== "HEAD" ? c.req.raw.body : undefined,
    });
    const headers = new Headers(response.headers);
    headers.delete("content-encoding");
    headers.delete("transfer-encoding");
    return new Response(response.body, { status: response.status, headers });
  } catch (err) {
    return c.json({ error: "Collabora unavailable" }, 502);
  }
}

// Serve index.html with server-side values injected (so the client never has
// to ask a second time). Replaces placeholders before sending.
async function serveIndexHtml() {
  const { getSetting } = await import("./utils/auth");
  let html = await Bun.file(`${import.meta.dir}/../public/index.html`).text();

  // Decide whether the "Create an account" link should show.
  // Registration is open if there are no users yet (first-user setup) OR the
  // allow_registration setting is "true".
  let registrationOpen = false;
  try {
    const userCount = await db`SELECT COUNT(*) as count FROM users`;
    const isFirstUser = parseInt(userCount[0].count) === 0;
    registrationOpen = isFirstUser || (await getSetting("allow_registration")) === "true";
  } catch {
    registrationOpen = false;
  }

  html = html.replaceAll("__REGISTRATION_DISPLAY__", registrationOpen ? "" : "none");

  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

// Static frontend (catch-all)
app.get("/*", async (c) => {
  const reqPath = c.req.path === "/" ? "/index.html" : c.req.path;

  // index.html gets server-side injection
  if (reqPath === "/index.html") {
    return serveIndexHtml();
  }

  const file = Bun.file(`${import.meta.dir}/../public${reqPath}`);
  if (await file.exists()) {
    return new Response(file);
  }
  // SPA fallback — also inject into index.html
  return serveIndexHtml();
});

// Startup
async function start() {
  console.log("🌩️  Mammatus Cloud starting...");

  await runMigrations();

  const dataDir = process.env.DATA_DIR || "./data";
  const initResult = storageInit(dataDir);
  if (initResult !== 0) {
    console.error("Failed to initialize storage engine");
    process.exit(1);
  }
  console.log(`📁 Storage initialized at ${dataDir}`);
  console.log("✅ Mammatus Cloud ready on port 3000");
}

start().catch((err) => {
  console.error("Startup failed:", err);
  process.exit(1);
});

export default {
  port: 3000,
  fetch: app.fetch,
};
