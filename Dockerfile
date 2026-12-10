# This file has not been built: see docs/deploy.md, section 9. Build it with `docker compose -f compose.prod.yml build`.
# One image for the server and its operator's commands: Node 24, the PostgreSQL 16 client tools the backup and restore run,
# every dependency (the server starts through tsx and the web app builds with Vite, both development dependencies), and the web app built.
FROM node:24-bookworm-slim

# The client tools come from the PostgreSQL project's repository: the distribution's own package can be another major version,
# and a restore needs 16.10 or newer.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
 && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc | gpg --dearmor -o /usr/share/keyrings/postgresql.gpg \
 && echo "deb [signed-by=/usr/share/keyrings/postgresql.gpg] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-16 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
COPY shared shared
COPY server server
COPY web web
COPY e2e e2e
COPY scripts scripts
# A checkout on Windows carries no execute bit, and the image runs these on Linux.
RUN chmod +x scripts/*.sh
# Not --omit=dev: `npm run start -w server` runs tsx and the web build needs Vite.
RUN npm ci
RUN npm run build -w web

# The files directory is a volume (compose.prod.yml); the unprivileged user owns it.
RUN mkdir -p /data/files && chown -R node:node /data
# HOST: inside the container the server listens on every address; compose.prod.yml publishes the port on the host's own address only.
ENV FILES_DIR=/data/files PORT=3000 HOST=0.0.0.0
USER node
EXPOSE 3000
CMD ["npm", "run", "start", "-w", "server"]
