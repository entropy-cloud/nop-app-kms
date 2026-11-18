# knowledge-query deployment image (WI-E2, improvement design §0/E-axis).
# Node >= 23.6 runs the strip-only TypeScript directly — no build step, matching the
# S0 zero-heavy-deps invariant. The only runtime dep (js-yaml) ships via the audited
# node_modules tree (lockfile-managed on the host); the index (index-data/) is an
# Operations artifact: mount it read-only, never bake it.
# Base image override for registry-restricted environments:
#   docker build --build-arg NODE_IMAGE=node:24-slim -f deploy/Dockerfile .
ARG NODE_IMAGE=node:25-alpine
FROM ${NODE_IMAGE}
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
COPY node_modules ./node_modules
COPY config.default.yaml server.ts index.ts vecpack.ts backfill-embeddings.ts ./
COPY src ./src
ENV NODE_ENV=production
EXPOSE 8120
# non-loopback binds are refused without a token (config fail-fast) — mount a config:
#   docker run -v $PWD/deploy/config.yaml:/etc/kqs/config.yaml:ro \
#              -v $PWD/index-data:/app/index-data:ro -p 8120:8120 kqs
CMD ["node", "server.ts", "serve", "--config", "/etc/kqs/config.yaml"]
