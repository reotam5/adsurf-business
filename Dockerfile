FROM node:22-alpine AS base
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci
COPY apps ./apps
COPY scripts ./scripts

FROM base AS build
RUN npm run build

FROM node:22-alpine AS runtime-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --omit=dev --workspace=@adsurf/api

FROM node:22-alpine AS api
RUN apk add --no-cache chromium nss freetype harfbuzz ca-certificates ttf-freefont
WORKDIR /app
COPY --from=runtime-deps /app/node_modules ./node_modules
COPY package.json ./package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/api/skills ./apps/api/skills
COPY apps/api/data ./apps/api/data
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
RUN npm run build --workspace=@adsurf/web && npx tsc -p apps/api/tsconfig.json

FROM node:22-alpine AS studio-api
RUN apk add --no-cache ffmpeg ca-certificates font-noto-cjk
WORKDIR /app
COPY --from=runtime-deps /app/node_modules ./node_modules
COPY package.json ./package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/api/data ./apps/api/data
COPY --from=studio-build /app/apps/api/dist ./apps/api/dist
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
CMD ["node", "scripts/ensure-studio-schema.mjs"]
