# 🌩️ Mammatus Cloud

A self-hosted cloud platform. No Jenga towers, no PHP, just files and editing.

## Architecture

- **Web layer**: Bun + Hono (TypeScript) — HTTP, auth, WOPI, API
- **Storage engine**: Zig shared library — file I/O, accessed via Bun FFI
- **Document editing**: Collabora Online — WOPI integration, works out of the box
- **Database**: PostgreSQL — user/file metadata
- **Frontend**: Vanilla JS — minimal, fast, no build step

## Quick Start

```bash
docker compose up --build
```

Then open http://localhost:9930. First user to register becomes admin.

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
