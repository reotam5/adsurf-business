FROM node:22-alpine
WORKDIR /runner
RUN npm install --ignore-scripts --no-audit --no-fund --save-exact postgres@3.4.9
COPY scripts ./scripts
COPY apps ./apps
COPY test-installer.mjs ./
CMD ["node","test-installer.mjs"]
