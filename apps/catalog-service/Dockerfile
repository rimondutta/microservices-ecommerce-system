FROM node:22-alpine AS base
RUN corepack enable && apk add --no-cache libc6-compat
WORKDIR /app

FROM base AS builder
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/contracts ./packages/contracts
COPY packages/config ./packages/config
COPY packages/logger ./packages/logger
COPY packages/validation ./packages/validation
COPY packages/observability ./packages/observability
COPY packages/messaging ./packages/messaging
COPY packages/service-kit ./packages/service-kit
COPY apps/catalog-service ./apps/catalog-service

RUN pnpm install --frozen-lockfile --filter @toyhourse/catalog-service...
RUN pnpm --filter "./packages/*" build && pnpm --filter @toyhourse/catalog-service build

FROM base AS runner
ENV NODE_ENV=production
WORKDIR /app

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 catalogsvc

COPY --from=builder --chown=catalogsvc:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=catalogsvc:nodejs /app/packages ./packages
COPY --from=builder --chown=catalogsvc:nodejs /app/apps/catalog-service ./apps/catalog-service

USER catalogsvc
EXPOSE 4003

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4003/health >/dev/null || exit 1

CMD ["node", "apps/catalog-service/dist/main.js"]
