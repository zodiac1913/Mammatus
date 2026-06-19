# OnlyOffice Wrangling Guide

How we tame OnlyOffice Document Server to work inside a single container without losing our minds.

## The Problem

OnlyOffice Document Server is designed to run as a standalone service with:
- Its own nginx (port 80)
- Its own PostgreSQL
- JWT token security on every request
- Service workers that cache aggressively
- Versioned URL paths that change on every build
- WebSocket connections for real-time editing
- A file conversion pipeline that generates absolute URLs

None of this plays nice when you want to embed it inside another app on a single port.

## Our Architecture

```
Browser → :3000 (Bun app) → serves static OO files from disk
                           → proxies /cache, /doc WebSocket to :8000 (docservice)
                           → also exposes :8000 directly for Editor.bin cache URLs
       → :80 (Bun app)    → catches any requests OO generates to localhost:80
```

Port 8000 is also exposed because OnlyOffice's docservice hardcodes its own port in the download URLs it sends via WebSocket messages, and we can't intercept/rewrite those.

## What We Do on Startup (docker/start.sh)

### 1. Start PostgreSQL first
OnlyOffice needs a database. We initialize PG, create both the `onlyoffice` and `mammatus` databases.

### 2. Run OnlyOffice entrypoint in background
Their `/app/ds/run-document-server.sh` script:
- Generates JWT keys (we override later)
- Runs migrations on the `onlyoffice` database
- Starts supervisord (docservice + converter)
- Starts their nginx
- Generates font lists and presentation themes

### 3. Wait for docservice to be ready
Poll `http://localhost:8000/healthcheck` until it responds.

### 4. Disable JWT (the "neutering")
After their startup script has finished and generated the config, we overwrite the token settings:

```python
config['services']['CoAuthoring']['token']['enable'] = {
    'request': {'inbox': False, 'outbox': False},
    'browser': False
}
```

Then restart docservice via `supervisorctl restart ds:docservice`.

### 5. Set siteUrl
Tell OnlyOffice its public URL is `http://localhost:3000/` so it generates correct URLs:

```python
config['services']['CoAuthoring']['server']['siteUrl'] = 'http://localhost:3000/'
```

## How We Serve OnlyOffice Assets (web/src/index.ts)

### Static files
OnlyOffice JS/CSS/fonts live at `/var/www/onlyoffice/documentserver/`.
We serve them directly from disk via Bun — no nginx needed.

### Versioned paths
OnlyOffice uses URLs like `/9.4.0-<hash>/web-apps/apps/presentationeditor/main/index.html`.
The version prefix is NOT part of the filesystem path, so we strip it:

```typescript
const versionMatch = path.match(/^\/\d+\.\d+\.\d+-[^/]+(\/.*)$/);
if (versionMatch) {
  fsPath = versionMatch[1];
}
```

### Double slashes
OnlyOffice generates paths like `/sdkjs/slide/themes//themes.js` (note double slash).
We normalize: `fsPath = fsPath.replace(/\/\//g, "/");`

### Dynamic requests (cache, doc sessions)
Anything that isn't a static file gets proxied to docservice on port 8000:
- `/cache/files/...` — converted document data
- `/doc/.../c/` — WebSocket/polling for real-time editing

### WebSocket proxy
The browser opens a WebSocket to `/9.4.0-hash/doc/<key>/c/?EIO=4&transport=websocket`.
We upgrade it and proxy to `ws://localhost:8000/doc/<key>/c/?...` (stripped version prefix).

### Port 80 listener
Bun also listens on port 80 inside the container because some OnlyOffice responses
reference `http://localhost/...` without a port.

## Service Worker Blocking

OnlyOffice tries to register a service worker. This causes stale cache issues.
We block it with:
1. HTML: `navigator.serviceWorker.getRegistrations().then(regs => regs.forEach(r => r.unregister()));`
2. HTTP header: `Service-Worker-Allowed: none` on proxied responses

## Content-Encoding Fix

OnlyOffice's nginx gzips responses. When we proxy via `fetch()`, Bun decompresses them,
but passes through the `Content-Encoding: gzip` header. The browser then tries to decompress
already-decompressed data → `ERR_CONTENT_DECODING_FAILED`.

Fix: strip encoding headers from proxied responses:
```typescript
headers.delete("content-encoding");
headers.delete("transfer-encoding");
```

## Config Location

`/etc/onlyoffice/documentserver/local.json` — this is the runtime config.
OnlyOffice's entrypoint overwrites it on every start, so any changes must happen AFTER their startup.

## Ports Summary

| Port | Service | Exposed? |
|------|---------|----------|
| 3000 | Bun (main app) | Yes - primary |
| 8000 | OnlyOffice docservice | Yes - needed for Editor.bin URLs |
| 80   | Bun (secondary listener) | No - internal only |
| 5432 | PostgreSQL | No - internal only |

## If OnlyOffice Updates Break Things

1. Check if they changed the config structure in `local.json`
2. Check if they changed the static file paths in `/var/www/onlyoffice/documentserver/`
3. Check if they changed the versioned URL format
4. Check if they re-enabled JWT in a way that ignores the `local.json` override
5. Check their nginx config at `/etc/nginx/sites-enabled/ds.conf`

## The Nuclear Option

If a OnlyOffice update makes this unmaintainable, alternatives:
- **Collabora** (same headaches, different flavor)
- **Pure client-side editors** (Tiptap + Luckysheet — no server component, limited format support)
- **WASM-based LibreOffice** (experimental, not production-ready as of 2026)
