FROM oven/bun:1 AS builder
WORKDIR /build

# Install Zig
RUN apt-get update && apt-get install -y wget xz-utils && \
    wget -q https://ziglang.org/download/0.13.0/zig-linux-x86_64-0.13.0.tar.xz && \
    tar -xf zig-linux-x86_64-0.13.0.tar.xz && \
    mv zig-linux-x86_64-0.13.0 /usr/local/zig && \
    ln -s /usr/local/zig/zig /usr/local/bin/zig && \
    rm zig-linux-x86_64-0.13.0.tar.xz

# Build Zig storage library
COPY storage/ ./storage/
RUN cd storage && zig build -Doptimize=ReleaseFast

# Install Bun dependencies
COPY web/package.json web/bun.lockb* ./web/
RUN cd web && bun install --production

# ==============================================================
# Final image: Collabora + PostgreSQL + our app
# ==============================================================
# Pinned: newer CODE images (after 26.04.2.1.1) are distroless — no /bin/sh or
# apt-get — so the RUN steps below can't execute. Don't switch back to :latest.
FROM collabora/code:26.04.2.1.1

USER root

# Install PostgreSQL, nginx, and Bun.
# PostgreSQL is pinned to 16 (from the official PGDG apt repo) because the
# existing mammatus_db volume was initialized by 16. The base image is
# Debian 13, whose default "postgresql" is 17 and refuses to open v16 data.
# Changing major versions requires a pg_upgrade or dump/restore first.
RUN mkdir -p /var/lib/apt/lists/partial && \
    apt-get update && \
    apt-get install -y postgresql-common ca-certificates sudo curl unzip nginx && \
    /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y && \
    apt-get install -y postgresql-16 postgresql-client-16 && \
    curl -fsSL https://bun.sh/install | bash && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

ENV PATH="/root/.bun/bin:${PATH}"

# Setup app directory
WORKDIR /app

# Copy built Zig library
COPY --from=builder /build/storage/zig-out/lib/libmammatus_storage.so /app/lib/

# Copy Bun app + node_modules
COPY --from=builder /build/web/node_modules /app/node_modules
# Cache bust: v2
COPY web/ /app/web/

# Copy lib to where FFI expects it
RUN mkdir -p /app/web/lib && cp /app/lib/libmammatus_storage.so /app/web/lib/

# Startup script
COPY docker/start-collabora.sh /mammatus-start.sh
COPY docker/init-jwt-secret.sh /mammatus-init-jwt-secret.sh
RUN chmod +x /mammatus-start.sh

# Nginx config for Collabora proxy
COPY docker/nginx-collabora.conf /mammatus-nginx-collabora.conf

# Data directory
RUN mkdir -p /data

EXPOSE 3000

ENTRYPOINT []
CMD ["/mammatus-start.sh"]
