FROM node:24-bookworm-slim AS build

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

COPY index.html vite.config.ts tsconfig.json tsconfig.server.json ./
COPY server ./server
COPY shared ./shared
COPY web ./web
COPY benchmark ./benchmark
COPY scripts ./scripts
RUN npm run build

FROM node:24-bookworm-slim AS runtime

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4721 \
    DEVFLOW_DATA_DIR=/var/lib/devflow

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && mkdir -p /var/lib/devflow && chown -R node:node /app /var/lib/devflow
COPY --from=build --chown=node:node /app/dist ./dist

USER node
VOLUME ["/var/lib/devflow"]
EXPOSE 4721
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4721/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/server/index.js"]
