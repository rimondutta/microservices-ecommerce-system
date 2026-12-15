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
COPY apps/notification-service ./apps/notification-service

RUN pnpm install --frozen-lockfile --filter @toyhourse/notification-service...
RUN pnpm --filter "./packages/*" build && pnpm --filter @toyhourse/notification-service build

FROM base AS runner
ENV NODE_ENV=production
WORKDIR /app

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 notifsvc

COPY --from=builder --chown=notifsvc:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=notifsvc:nodejs /app/packages ./packages
COPY --from=builder --chown=notifsvc:nodejs /app/apps/notification-service ./apps/notification-service

USER notifsvc
EXPOSE 4008

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4008/health >/dev/null || exit 1

CMD ["node", "apps/notification-service/dist/main.js"]
