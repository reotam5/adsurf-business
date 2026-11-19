FROM node:22-alpine AS base
WORKDIR /app
COPY package.json package-lock.json ./
COPY vendor ./vendor
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
# VED (HIS v10 point 8): the opencut-core workspace package must be present
# before npm ci - a workspace listed in the root manifest without its
# package.json makes npm ci fail.
COPY packages/opencut-core/package.json packages/opencut-core/package.json
# Skip only optional native CUDA downloads; browser providers are unchanged.
RUN ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm ci
COPY apps ./apps
COPY scripts ./scripts
COPY packages ./packages

FROM base AS build
RUN npm run build

FROM node:22-alpine AS runtime-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY vendor ./vendor
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/opencut-core/package.json packages/opencut-core/package.json
# Skip only optional native CUDA downloads; retain all other install hooks.
RUN ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm ci --omit=dev --workspace=@adsurf/api

FROM node:22-alpine AS api
RUN apk add --no-cache chromium nss freetype harfbuzz ca-certificates ttf-freefont
WORKDIR /app
COPY --from=runtime-deps /app/node_modules ./node_modules
COPY package.json ./package.json
COPY vendor ./vendor
COPY apps/api/package.json ./apps/api/package.json
COPY apps/api/skills ./apps/api/skills
COPY apps/api/data ./apps/api/data
COPY packages/opencut-core/package.json ./packages/opencut-core/package.json
COPY --from=build /app/packages/opencut-core/dist ./packages/opencut-core/dist
COPY --from=build /app/packages/opencut-core/fonts ./packages/opencut-core/fonts
COPY --from=build /app/packages/opencut-core/LICENSE-OPENCUT ./packages/opencut-core/LICENSE-OPENCUT
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/.output ./apps/api/.output
ENV NODE_ENV=production
ENV CHROMIUM_PATH=/usr/bin/chromium
ENV HOST=0.0.0.0
ENV NITRO_HOST=0.0.0.0
ENV NITRO_PORT=3000
WORKDIR /app/apps/api
EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]

FROM api AS worker
RUN apk add --no-cache ffmpeg ca-certificates fontconfig font-noto-cjk
CMD ["node", "dist/worker.js"]

FROM nginx:1.27-alpine AS web
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf

FROM api AS db-migrate
WORKDIR /app
COPY scripts ./scripts
CMD ["node", "scripts/ensure-schema.mjs"]

FROM base AS studio-build
# VED build order (HIS v10 point 8): opencut-core FIRST (emits dist/ + the
# bundled fonts via copy-assets.mjs), then the deterministic font assets are
# staged into the web app's public dir so the web build carries them, then
# web and API build against the BUILT package.
RUN npm run build --workspace=opencut-core \
  && node scripts/copy-ved-fonts.mjs \
  && node scripts/build-ved-css.mjs \
  && npm run build --workspace=@adsurf/web \
  && npx tsc -p apps/api/tsconfig.json

FROM node:22-alpine AS studio-api
RUN apk add --no-cache ffmpeg ca-certificates font-noto-cjk
WORKDIR /app
COPY --from=runtime-deps /app/node_modules ./node_modules
COPY package.json ./package.json
COPY vendor ./vendor
COPY apps/api/package.json ./apps/api/package.json
# VED: the workspace symlink node_modules/opencut-core -> packages/opencut-core
# must resolve at runtime; ship the BUILT package (dist + fonts + manifest).
COPY packages/opencut-core/package.json ./packages/opencut-core/package.json
COPY --from=studio-build /app/packages/opencut-core/dist ./packages/opencut-core/dist
COPY --from=studio-build /app/packages/opencut-core/fonts ./packages/opencut-core/fonts
COPY --from=studio-build /app/packages/opencut-core/LICENSE-OPENCUT ./packages/opencut-core/LICENSE-OPENCUT
COPY apps/api/data ./apps/api/data
COPY --from=studio-build /app/apps/api/dist ./apps/api/dist
COPY scripts/install-del-release-schema.mjs scripts/del-schema-contract.mjs /app/scripts/
COPY scripts/install-ved-upgrade-schema.mjs /app/scripts/
COPY apps/api/src/node-billing/release-migrations/20261115-account-deletion-v1.sql /app/apps/api/src/node-billing/release-migrations/
COPY apps/api/src/node-studio/ved-migrations /app/apps/api/src/node-studio/ved-migrations
WORKDIR /app/apps/api
ENV PORT=3000
EXPOSE 3000
CMD ["node", "dist/node-studio-server.js"]

FROM nginx:1.27-alpine AS studio-web
COPY --from=studio-build /app/apps/web/dist /usr/share/nginx/html
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf

FROM studio-api AS studio-migrate
WORKDIR /app
COPY scripts ./scripts
COPY apps/api/src/node-billing/migration.sql ./apps/api/src/node-billing/migration.sql
COPY apps/api/src/node-studio/migration.sql ./apps/api/src/node-studio/migration.sql
COPY apps/api/src/db/rcv-claim-migration.sql ./apps/api/src/db/rcv-claim-migration.sql
CMD ["node", "scripts/ensure-studio-schema.mjs"]

# (studio-web serves /fonts/bundled/* because copy-ved-fonts.mjs staged the
# fonts into apps/web/public before the web build; vite copies public/ into
# dist verbatim.)

# --- VED headless render bundle (HIS v9 point 10) ---------------------------
# Real build step, no empty volume: esbuild bundles the headless page
# (apps/api/src/ved-render/render-headless.ts) against the BUILT opencut-core
# workspace package, with the opencut-wasm async bootstrap alias
# (wasm-esm-init.ts). Output: render.js + render.html + fonts/bundled/.
FROM studio-build AS ved-render-bundle-build
RUN node apps/api/src/ved-render/build-render-bundle.mjs /app/ved-render-bundle

# --- VED render worker image -------------------------------------------------
# studio-api ships ffmpeg/certs/font-noto-cjk but NO Chromium (HIS v9 point
# 10); the render page runs in real Chromium, so this stage installs it with
# the Alpine font stack the page's canvas/text rendering needs. The bundle is
# COPIED IN (immutable image content), not mounted. The media/output spool is
# a bounded DISK volume configured in deploy/studio-ved-render.compose.yml
# (VED_RENDER_SPOOL_DIR, HOME overridden there) - never tmpfs/RAM.
FROM studio-api AS studio-ved-render
# util-linux provides `flock` for the spool exclusivity wrapper (HIS arch
# D: lifetime-held advisory OS lock on a stable lock inode; busybox's
# flock applet is not relied on). The wrapper script ships with the worker
# source and is the service entrypoint (see compose overlay command).
RUN apk add --no-cache chromium nss freetype harfbuzz ttf-freefont util-linux \
  && mkdir -p /var/tmp/ved-spool \
  && chown -R 1000:1000 /var/tmp/ved-spool
COPY --from=ved-render-bundle-build /app/ved-render-bundle /app/ved-render-bundle
COPY apps/api/src/ved-render-worker-flock.sh /app/ved-render/ved-render-worker-flock.sh

FROM studio-api AS studio-ved-schema
WORKDIR /app
COPY scripts/install-ved-schema.mjs ./scripts/install-ved-schema.mjs
COPY apps/api/src/node-studio/ved-migrations ./apps/api/src/node-studio/ved-migrations
ENTRYPOINT ["node", "scripts/install-ved-schema.mjs"]

FROM studio-api AS studio-bil-schema
WORKDIR /app
COPY scripts/install-bil-release-schema.mjs ./scripts/install-bil-release-schema.mjs
COPY apps/api/src/node-billing/release-migrations ./apps/api/src/node-billing/release-migrations
ENTRYPOINT ["node", "scripts/install-bil-release-schema.mjs"]
