# Hosted, multi-tenant unicorn (ADR-0046) and per-visitor demo mode. See docs/HOSTED.md.
FROM node:22-bookworm-slim AS web-build
WORKDIR /app
COPY web/package.json web/package-lock.json ./web/
RUN --mount=type=cache,target=/root/.npm npm --prefix web ci --no-audit --no-fund
COPY web ./web
RUN npm --prefix web run build

FROM node:22-bookworm-slim AS server-build
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY . .
RUN npm run server:build

FROM node:22-bookworm-slim
ARG BUILD_ID=""
ARG BUILD_TIMESTAMP=""
ENV NODE_ENV=production \
    NODE_OPTIONS="--max-old-space-size=448" \
    UNICORN_DATA_DIR=/data \
    UNICORN_MIGRATIONS=/app/migrations \
    UNICORN_WEB_DIR=/app/dist/web \
    PORT=8787 \
    UNICORN_BUILD_ID=$BUILD_ID \
    UNICORN_BUILD_TIMESTAMP=$BUILD_TIMESTAMP
WORKDIR /app
COPY --from=server-build /app/dist/server.mjs /app/dist/server.mjs.map ./dist/
COPY --from=web-build /app/dist/web ./dist/web
COPY --from=server-build /app/migrations ./migrations
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--enable-source-maps", "dist/server.mjs"]
