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
COPY apps/auth-service ./apps/auth-service

RUN pnpm install --frozen-lockfile --filter @toyhourse/auth-service...
RUN pnpm --filter "./packages/*" build && pnpm --filter @toyhourse/auth-service build

FROM base AS runner
ENV NODE_ENV=production
WORKDIR /app

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 authsvc

COPY --from=builder --chown=authsvc:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=authsvc:nodejs /app/packages ./packages
COPY --from=builder --chown=authsvc:nodejs /app/apps/auth-service ./apps/auth-service

USER authsvc
EXPOSE 4001

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4001/health >/dev/null || exit 1

CMD ["node", "apps/auth-service/dist/main.js"]
