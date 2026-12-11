# syntax=docker/dockerfile:1
FROM node:22-slim AS builder
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/package.json
COPY packages/cli/package.json packages/cli/package.json
COPY packages/web/package.json packages/web/package.json
RUN pnpm install --frozen-lockfile
COPY packages ./packages
COPY scripts ./scripts
ENV DOCKER_BUILD=1 NEXT_TELEMETRY_DISABLED=1
RUN pnpm build && cp -rL /app/packages/core/node_modules/pdfjs-dist /app/pdfjs-dist-bundle

FROM node:22-slim AS runner
WORKDIR /app
# 仅预装轻量 poppler-utils / poppler-data 与基础中文字体用于 PDF 转图，严禁安装 ffmpeg
RUN apt-get update && apt-get install -y --no-install-recommends poppler-utils poppler-data fonts-wqy-zenhei ca-certificates curl && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000 COURSE_NOTES_DATA_DIR=/app/data TRACENOTE_DOCKER=1
COPY --from=builder --chown=node:node /app/packages/web/.next/standalone ./
COPY --from=builder --chown=node:node /app/packages/web/.next/static ./packages/web/.next/static
COPY --from=builder --chown=node:node /app/packages/web/public ./packages/web/public
COPY --from=builder --chown=node:node /app/pdfjs-dist-bundle ./node_modules/pdfjs-dist
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
VOLUME ["/app/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD curl -fsS http://127.0.0.1:3000/api/health >/dev/null || exit 1
CMD ["node", "packages/web/server.js"]
