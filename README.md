# 🌩️ Mammatus Cloud

A self-hosted cloud platform. No Jenga towers, no PHP, just files and editing.

## Architecture

- **Web layer**: Bun + Hono (TypeScript) — HTTP, auth, WOPI, API
- **Storage engine**: Zig shared library — file I/O, accessed via Bun FFI
- **Document editing**: Collabora Online — WOPI integration, works out of the box
- **Database**: PostgreSQL — user/file metadata
- **Frontend**: Vanilla JS — minimal, fast, no build step

Lightning's source is maintained separately. Its downloads currently show
**Coming Soon**; publishing a release does not automatically enable them.

## Quick Start

Install Docker Engine with Docker Compose on Linux, or Docker Desktop on
Windows or macOS, and start Docker. The current Dockerfile uses an x86-64 Zig
toolchain; other CPU architectures may need x86-64 emulation and are not
verified.

**Linux / macOS:**

```bash
./spin_up-mammatus.sh
```

**Windows (PowerShell):**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\spin_up-mammatus.ps1
```

Or, on any platform, run:

```bash
docker compose up -d --build
```

For local setup, open http://localhost:9930 once startup finishes. On a new
database, the administrator account setup appears automatically. Register with
your email, username, and password. The first account becomes administrator.
After setup, sign-in is shown and public registration is initially closed
afterward. Restrict network access until you have created that account: anyone
who reaches the server first can register it.

Docker generates a unique JWT secret on first startup and keeps it in the
`mammatus_data` volume. Back up that volume to preserve the secret and uploaded
files. Replacing the secret or deleting the volume signs users out. An existing
deployment switching from the previous placeholder secret will also require
users to sign in again. Alternatively, set a long, unique `JWT_SECRET` in an
untracked `.env` file before startup.

For deployment, HTTPS is required: terminate TLS at a reverse proxy and restrict
direct access to Compose's unencrypted HTTP ports `9930` and `9980` using a
Docker-aware firewall or private network. Configure your public
Mammatus origin as Collabora's allowed WOPI host in the untracked `.env` file,
using Collabora's `aliasgroup1` syntax, for example:

```dotenv
COLLABORA_WOPI_HOST=https://cloud\.example\.com
```

Without this setting, Collabora allows the first WOPI host it sees. The reverse
proxy must route `/browser/`, `/hosting/`, and `/cool/` to port `9980`,
including WebSocket upgrades, and other requests to port `9930`. Preserve the
public host and protocol in the forwarded headers.

### Nginx Proxy Manager

Create a proxy host for your HTTPS domain with these settings:

- **Scheme:** `http`
- **Forward Hostname / IP:** the Mammatus server's LAN address
- **Forward Port:** `9930`
- Enable **Websockets Support** and disable **Cache Assets**.
- Select your certificate and enable **Force SSL**. If using Cloudflare, use
  **Full (strict)** SSL/TLS with a valid certificate on Nginx Proxy Manager.

In the proxy host's **Advanced** tab, add the following. Replace every
`192.0.2.10` with the Mammatus server's LAN address. Do not add a `location /`
block: Nginx Proxy Manager creates the default location from the host settings.

```nginx
client_max_body_size 10G;
proxy_request_buffering off;

location ^~ /browser/ {
    proxy_pass http://192.0.2.10:9980;
    proxy_set_header Host $http_host;
}

location ^~ /hosting/ {
    proxy_pass http://192.0.2.10:9980;
    proxy_set_header Host $http_host;
}

location ^~ /cool/ {
    proxy_pass http://192.0.2.10:9980;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "Upgrade";
    proxy_set_header Host $http_host;
    proxy_read_timeout 36000s;
}
```

Port `9980` handles Collabora; the default Nginx Proxy Manager location forwards
Mammatus pages and API requests to port `9930`. The `/cool/` location handles
both WebSocket URL forms used by Collabora. If the login page is unstyled,
check that the proxy host's forward IP and port are correct and **Cache Assets**
is disabled; a `502` for CSS or JavaScript means the proxy cannot serve them.
Nginx Proxy Manager's `10G` limit does not override Mammatus's per-user upload
limits.

### Starting over

Back up the database and uploaded files first. The reset script asks separately
whether to delete the database and whether to delete uploaded files, shows the
volume names, and requires you to type `DELETE` before removing either. To
start completely fresh and create a new administrator, select both. Deleting
only the database leaves old files orphaned; deleting only files leaves database
records referring to missing files. Choosing neither just starts the existing
installation.

**Linux / macOS:** run `./create_a_new_mammatus.sh`.

**Windows (PowerShell):**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\create_a_new_mammatus.ps1
```

To stop without deleting data, run `docker compose stop`. To start again, use
the spin-up script above.

## Troubleshooting

- **Mammatus web app:** open http://localhost:9930. Port `9930` maps to the app.
- **Collabora:** port `9980` is the document-editing service, not the Mammatus web UI. Its discovery endpoint is http://localhost:9980/hosting/discovery; a successful response is XML, not an interactive page.
- **Connection reset or startup failures:** check `docker compose ps` and `docker compose logs mammatus`. If the logs show a database migration error, back up your data, update to the latest source and run the spin-up script. Migrations run automatically at startup; do not delete volumes merely to troubleshoot.

## Development (without Docker)

### Prerequisites
- Bun >= 1.0
- Zig >= 0.13
- PostgreSQL 16+

### Steps

```bash
# Build Zig storage library
cd storage && zig build && cd ..

# Copy library
cp storage/zig-out/lib/libmammatus_storage.so web/lib/

# Install JS deps
cd web && bun install

# Set env vars
export DATABASE_URL=postgres://mammatus:mammatus@localhost:5432/mammatus
export DATA_DIR=./data
export JWT_SECRET="$(openssl rand -hex 32)"

# Run
bun run src/index.ts
```

## Auth Model

- First registered user is automatically admin
- Admins control whether registration is open or closed
- Admins can create/deactivate/delete users and promote other admins
- Setting: `allow_registration` — toggleable by any admin

## API Endpoints

### Auth
- `POST /api/auth/register` — Create account (if allowed)
- `POST /api/auth/login` — Get JWT token
- `GET /api/auth/me` — Current user info

### Files
- `GET /api/files?parent_id=` — List files/folders
- `POST /api/files/mkdir` — Create folder
- `POST /api/files/upload` — Upload file (multipart)
- `GET /api/files/:id/download` — Download file
- `DELETE /api/files/:id` — Delete file/folder

### Admin
- `GET /api/admin/users` — List all users
- `POST /api/admin/users` — Create user
- `PATCH /api/admin/users/:id` — Update user (active/admin status)
- `DELETE /api/admin/users/:id` — Delete user
- `GET /api/admin/settings` — Get settings
- `PUT /api/admin/settings/:key` — Update setting

### WOPI (Collabora integration)
- `GET /wopi/files/:id` — CheckFileInfo
- `GET /wopi/files/:id/contents` — GetFile
- `POST /wopi/files/:id/contents` — PutFile
- `POST /wopi/token/:id` — Generate WOPI access token
