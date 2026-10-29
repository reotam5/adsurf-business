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
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY apps/api/src/studio/templates ./apps/api/dist/studio/templates
ENV NODE_ENV=production
ENV CHROMIUM_PATH=/usr/bin/chromium
WORKDIR /app/apps/api
EXPOSE 3000
CMD ["node", "dist/server.js"]

FROM api AS worker
RUN apk add --no-cache ffmpeg ca-certificates fontconfig font-noto-cjk
CMD ["node", "dist/worker.js"]

FROM worker AS studio-worker
ENV STUDIO_AI_ENABLED=false
ENV STUDIO_IMAGE_ENABLED=false
ENV STUDIO_VIDEO_ENABLED=false
CMD ["node", "dist/studio/worker.js"]

FROM nginx:1.27-alpine AS web
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
