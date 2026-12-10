# syntax=docker/dockerfile:1
FROM node:22-slim AS builder
WORKDIR /app
RUN npm install -g pnpm@12.6.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/package.json
COPY packages/cli/package.json packages/cli/package.json
COPY packages/web/package.json packages/web/package.json
RUN pnpm install --frozen-lockfile
COPY packages ./packages
COPY scripts ./scripts
ENV DOCKER_BUILD=1 NEXT_TELEMETRY_DISABLED=1
RUN pnpm build

FROM node:22-slim AS runner
WORKDIR /app
# 仅预装轻量 poppler-utils / poppler-data 与基础中文字体用于 PDF 转图，严禁安装 ffmpeg
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils poppler-data fonts-wqy-zenhei ca-certificates curl && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000 COURSE_NOTES_DATA_DIR=/app/data
COPY --from=builder /app/packages/web/.next/standalone ./
COPY --from=builder /app/packages/web/.next/static ./packages/web/.next/static
COPY --from=builder /app/packages/web/public ./packages/web/public
RUN mkdir -p /app/data
VOLUME ["/app/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD curl -fsS http://127.0.0.1:3000/api/health >/dev/null || exit 1
CMD ["node", "packages/web/server.js"]
