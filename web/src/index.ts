import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { authRoutes } from "./routes/auth";
import { filesRoutes } from "./routes/files";
import { wopiRoutes } from "./routes/wopi";
import { adminRoutes } from "./routes/admin";
import { db } from "./db/client";
import { runMigrations } from "./db/migrate";
import { storageInit } from "./storage/ffi";

const app = new Hono();

// Middleware
app.use("*", logger());
app.use("*", cors());

// Routes
app.route("/api/auth", authRoutes);
app.route("/api/files", filesRoutes);
app.route("/api/admin", adminRoutes);
app.route("/wopi", wopiRoutes);

// Health check
app.get("/health", (c) => c.json({ status: "ok" }));

// Proxy OnlyOffice web resources (editor JS, CSS, fonts, etc.)
// OnlyOffice serves from versioned paths and /web-apps/
app.all("/web-apps/*", async (c) => {
  return proxyToOnlyOffice(c);
});
app.all("/cache/*", async (c) => {
  return proxyToOnlyOffice(c);
});
// Versioned paths like /9.4.0-xxxxx/web-apps/...
app.all("/:version{[0-9]+\\.[0-9]+\\.[0-9]+.*}/web-apps/*", async (c) => {
  return proxyToOnlyOffice(c);
});
app.all("/:version{[0-9]+\\.[0-9]+\\.[0-9]+.*}/sdkjs/*", async (c) => {
  return proxyToOnlyOffice(c);
});

async function proxyToOnlyOffice(c: any) {
  const path = c.req.path;
  // OnlyOffice's nginx runs on port 80 inside the container
  const url = `http://localhost:80${path}`;
  try {
    const response = await fetch(url, {
      method: c.req.method,
      headers: {
        "Host": "localhost",
      },
    });
    return new Response(response.body, {
      status: response.status,
      headers: response.headers,
    });
  } catch (err) {
    return c.json({ error: "OnlyOffice service unavailable" }, 502);
  }
}

// Proxy OnlyOffice API endpoint
app.all("/onlyoffice/*", async (c) => {
  const path = c.req.path.replace("/onlyoffice", "");
  const url = `http://localhost:80${path}`;
  try {
    const response = await fetch(url, {
      method: c.req.method,
      headers: {
        "Host": "localhost",
      },
    });
    return new Response(response.body, {
      status: response.status,
      headers: response.headers,
    });
  } catch (err) {
    return c.json({ error: "OnlyOffice service unavailable" }, 502);
  }
});

// Static frontend
app.get("/*", async (c) => {
  const path = c.req.path === "/" ? "/index.html" : c.req.path;
  const file = Bun.file(`${import.meta.dir}/../public${path}`);
  if (await file.exists()) {
    return new Response(file);
  }
  // SPA fallback
  return new Response(Bun.file(`${import.meta.dir}/../public/index.html`));
});

// Startup
async function start() {
  console.log("🌩️  Mammatus Cloud starting...");

  // Run database migrations
  await runMigrations();

  // Initialize Zig storage engine
  const dataDir = process.env.DATA_DIR || "./data";
  const initResult = storageInit(dataDir);
  if (initResult !== 0) {
    console.error("Failed to initialize storage engine");
    process.exit(1);
  }
  console.log(`📁 Storage initialized at ${dataDir}`);

  const onlyofficeUrl = process.env.ONLYOFFICE_URL || "http://localhost:8000";
  console.log(`📝 OnlyOffice at ${onlyofficeUrl}`);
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
