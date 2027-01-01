# syntax=docker/dockerfile:1
ARG BASE_IMAGE=node:22-alpine
FROM ${BASE_IMAGE} AS base
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S tuoda && adduser -S -G tuoda tuoda

FROM base AS build
WORKDIR /app
ENV NODE_ENV=development
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/core/package.json ./packages/core/
COPY services/api/package.json ./services/api/
COPY clients/local-core/package.json ./clients/local-core/
RUN npm ci --include=dev
COPY scripts ./scripts
COPY docs/spec/ruleset.json ./docs/spec/ruleset.json
COPY packages/core ./packages/core
COPY services/api ./services/api
COPY clients/local-core ./clients/local-core
RUN node scripts/sync-ruleset.mjs \
 && npm run build -w @tuoda/core \
 && npm run build -w @tuoda/api \
 && npm prune --omit=dev

FROM base AS api
COPY --from=build --chown=tuoda:tuoda /app/node_modules ./node_modules
COPY --from=build --chown=tuoda:tuoda /app/packages/core/dist ./packages/core/dist
COPY --from=build --chown=tuoda:tuoda /app/packages/core/package.json ./packages/core/package.json
COPY --from=build --chown=tuoda:tuoda /app/services/api/dist ./dist
COPY --from=build --chown=tuoda:tuoda /app/services/api/package.json ./package.json
COPY --chown=tuoda:tuoda deploy/db ./deploy/db
COPY --chown=tuoda:tuoda deploy/kms ./deploy/kms
USER tuoda
EXPOSE 8080
CMD ["node", "dist/main.js"]

FROM api AS worker
CMD ["node", "dist/worker.js"]
