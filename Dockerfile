# Config comes from the environment at runtime; no key or .env ends up in the image.
FROM node:26.15.1-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY vendor ./vendor
RUN npm ci --ignore-scripts
COPY . .
RUN npm test && npm run build && npm prune --omit=dev --ignore-scripts

FROM node:26.15.1-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
WORKDIR /app
ENV NODE_ENV=production SENTRY_STATUS_FILE=/sentry/status.json
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/vendor ./vendor
COPY --from=build /app/dist/src ./dist/src
COPY --from=build /app/config ./config
RUN mkdir -p data /sentry && chown node:node data /sentry
USER node
CMD ["node", "dist/src/index.js"]
