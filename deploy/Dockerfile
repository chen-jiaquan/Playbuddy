# syntax=docker/dockerfile:1
# 参考实现：仓库按 packages/core（共享领域内核）+ services/api（api/worker/migrate 入口）布局后启用构建
FROM node:22-alpine AS base
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S paybuddy && adduser -S -G paybuddy paybuddy

FROM base AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY packages/core ./packages/core
COPY services/api ./services/api
RUN npm run build -w @paybuddy/core && npm run build -w @paybuddy/api

FROM base AS api
COPY --from=build --chown=paybuddy:paybuddy /app/node_modules ./node_modules
COPY --from=build --chown=paybuddy:paybuddy /app/packages/core/dist ./packages/core/dist
COPY --from=build --chown=paybuddy:paybuddy /app/services/api/dist ./dist
USER paybuddy
EXPOSE 8080
CMD ["node", "dist/main.js"]

FROM api AS worker
CMD ["node", "dist/worker.js"]
