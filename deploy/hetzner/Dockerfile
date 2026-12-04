# The FabSwarm API for mergit's shared Hetzner box (docs/HOSTING.md). Build it on the laptop, from a `git archive HEAD` export of the repo (the
# commit, not the working tree), never on the box. Dockerfile.dockerignore keeps keys, node_modules and history out. The API needs no secret:
# chain mode only reads the chain.
FROM node:24-slim

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable

WORKDIR /app
COPY . .
# Only the API and the workspace packages it imports (@fabswarm/core, @fabswarm/adapter-evm), same filter Render used.
RUN pnpm install --frozen-lockfile --filter @fabswarm/api...

# /data is the compose volume (the database and the snapshot). Owned by the unprivileged user so the first volume created from it is too.
RUN mkdir /data && chown node:node /data
USER node

# Restores /data/snapshot.sqlite into /data/live.sqlite once (validated), then starts `node services/api/src/main.ts`.
CMD ["bash", "scripts/render-api-start.sh"]
