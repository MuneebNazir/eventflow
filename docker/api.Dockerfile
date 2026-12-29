# syntax=docker/dockerfile:1
# One image for the API (node dist/main.js) and the worker (node dist/worker.js).
# The "migrate" target is the build stage, which still has the Prisma CLI.

FROM node:24.24.0-alpine AS base
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared ./packages/shared
COPY apps/api/package.json apps/api/prisma.config.ts ./apps/api/
COPY apps/api/prisma ./apps/api/prisma
# Runs the shared package's prepare (tsc) and the api postinstall (prisma generate).
RUN --mount=type=cache,id=pnpm-store,target=/root/.local/share/pnpm/store \
    pnpm install --frozen-lockfile --filter @eventflow/api...
COPY apps/api ./apps/api
RUN pnpm --filter @eventflow/api build \
 && pnpm --filter @eventflow/api deploy --prod --ignore-scripts /out

FROM build AS migrate
WORKDIR /repo/apps/api
CMD ["node", "node_modules/prisma/build/index.js", "migrate", "deploy"]

FROM node:24.24.0-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 3001 9100
CMD ["node", "dist/main.js"]
